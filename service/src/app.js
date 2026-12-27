import { games, getBoard } from '../../boards/index.js'
import { cleanHandle } from './handle.js'
import { connectionHash, hashKey, issueTicket, networkHash, readTicket, validKey } from './identity.js'
import { boardKey, checkScore, periodKeys } from './rules.js'
import { createStore } from './store.js'

// Offline copies opened from disk send the origin "null".
const ORIGINS = new Set(['https://dills122.github.io', 'https://shwimp.dev', 'null'])
const LOCAL_ORIGIN = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/

const PERIODS = ['today', 'week', 'all']
const MAX_BODY = 2048
const MAX_ROWS = 50
const CACHE_SECONDS = 15

const STATUS = {
  bad_request: 400,
  key_required: 401,
  origin_refused: 403,
  not_found: 404,
  handle_required: 409,
  ticket_used: 409,
  ticket_expired: 410,
  too_large: 413,
  handle_refused: 422,
  score_refused: 422,
  ticket_invalid: 422,
  slow_down: 429,
  unavailable: 503
}

// Thrown anywhere in a request to answer with one of the codes above.
class Refusal extends Error {
  constructor(code) {
    super(code)
    this.code = code
  }
}
const refuse = (code) => {
  throw new Refusal(code)
}

const reply = (status, body) =>
  new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: {
      ...(body !== undefined && { 'Content-Type': 'application/json; charset=utf-8' }),
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff'
    }
  })

const isDev = (env) => env.DEV === '1'
const allowedOrigin = (origin, env) => ORIGINS.has(origin) || (isDev(env) && LOCAL_ORIGIN.test(origin))

function boardFor(env, game, id) {
  const board = getBoard(game, id)
  if (!board || (board.dev && !isDev(env))) refuse('not_found')
  return board
}

const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value)

async function readBody(request, fields, optional = []) {
  const chunks = []
  let size = 0
  for await (const chunk of request.body ?? []) {
    size += chunk.byteLength
    if (size > MAX_BODY) refuse('too_large')
    chunks.push(chunk)
  }
  let body
  try {
    body = JSON.parse(await new Blob(chunks).text())
  } catch {
    refuse('bad_request')
  }
  if (!isObject(body)) refuse('bad_request')
  const known = [...fields, ...optional]
  if (fields.some((field) => !Object.hasOwn(body, field)) || Object.keys(body).some((field) => !known.includes(field)))
    refuse('bad_request')
  return body
}

function secretOf(env) {
  if (!env.SIGNING_SECRET) throw new Error('SIGNING_SECRET is missing')
  return env.SIGNING_SECRET
}

export function createApp({ now = Date.now } = {}) {
  async function player(request) {
    const key = request.headers.get('Authorization')?.match(/^Player (\S+)$/)?.[1]
    return validKey(key) ? hashKey(key) : null
  }
  const requirePlayer = async (request) => (await player(request)) ?? refuse('key_required')

  async function count(limiter, key) {
    if (!(await limiter.limit({ key })).success) refuse('slow_down')
  }

  // The numbers are in infra/main.tf. The network limits are loose, because a whole school can share one.
  const countForNetwork = async (limiter, request, env) =>
    count(limiter, await networkHash(secretOf(env), request.headers.get('CF-Connecting-IP')))

  // Every write counts against the network, the connection, and the player when there is one.
  async function countWrite(request, env) {
    await countForNetwork(env.NET_LIMIT, request, env)
    const conn = await connectionHash(secretOf(env), {
      ip: request.headers.get('CF-Connecting-IP'),
      userAgent: request.headers.get('User-Agent')
    })
    await count(env.CONN_LIMIT, conn)
    const keyHash = await player(request)
    if (keyHash) await count(env.PLAYER_LIMIT, keyHash)
    return conn
  }

  // The top rows, kept per board and period in a slot that changes every 15 seconds.
  const cacheKey = (url, board, period, time) =>
    new URL(`/cache/${boardKey(board)}/${periodKeys(time)[period]}/${Math.floor(time / (CACHE_SECONDS * 1000))}`, url).href

  async function topRows(url, env, ctx, board, period) {
    const time = now()
    const key = cacheKey(url, board, period, time)
    const cached = await caches.default.match(key)
    if (cached) return cached.json()
    const rows = await createStore(env.DB).top({ board, period, limit: MAX_ROWS, now: time })
    ctx.waitUntil(
      caches.default.put(key, new Response(JSON.stringify(rows), { headers: { 'Cache-Control': `max-age=${CACHE_SECONDS}` } }))
    )
    return rows
  }

  // Counted apart from scores: a ticket costs no database work, and a refused one loses the run.
  async function postRun({ request, env }) {
    await countForNetwork(env.RUN_LIMIT, request, env)
    const { game } = await readBody(request, ['game'])
    if (typeof game !== 'string') refuse('bad_request')
    if (!Object.hasOwn(games, game)) refuse('not_found')
    boardFor(env, game, games[game][0].id)
    return reply(201, { ticket: await issueTicket(secretOf(env), { game, now: now() }) })
  }

  async function postScores({ request, env, url }) {
    const conn = await countWrite(request, env)
    const keyHash = await requirePlayer(request)
    const body = await readBody(request, ['ticket', 'scores'])
    if (!isObject(body.scores) || Object.keys(body.scores).length === 0) refuse('bad_request')
    const time = now()
    const ticket = await readTicket(secretOf(env), body.ticket, time)
    if (ticket.error) refuse(ticket.error)
    const scores = Object.entries(body.scores).map(([id, value]) => ({ board: boardFor(env, ticket.game, id), value }))
    if (scores.some(({ board, value }) => checkScore(board, value, time - ticket.issuedAt))) refuse('score_refused')

    const store = createStore(env.DB)
    const person = (await store.findPlayer(keyHash)) ?? refuse('handle_required')
    const saved = await store.saveRun({ runId: ticket.id, game: ticket.game, player: person, conn, scores, now: time })
    if (saved.error) refuse(saved.error)
    // So the player finds their new score on the board without waiting out the cache.
    await Promise.all(
      scores.flatMap(({ board }) => PERIODS.map((period) => caches.default.delete(cacheKey(url, board, period, time))))
    )
    return reply(200, saved.result)
  }

  function period(url) {
    const value = url.searchParams.get('period') ?? 'today'
    return PERIODS.includes(value) ? value : refuse('bad_request')
  }

  async function getBoardRows({ env, ctx, url, params: [game, id] }) {
    const board = boardFor(env, game, id)
    const limit = url.searchParams.get('limit') ?? '10'
    if (!/^\d{1,2}$/.test(limit) || Number(limit) < 1 || Number(limit) > MAX_ROWS) refuse('bad_request')
    const rows = await topRows(url, env, ctx, board, period(url))
    const { name, format, better, unit, labels } = board
    return reply(200, { board: { name, format, better, unit, labels }, rows: rows.slice(0, Number(limit)) })
  }

  async function getOwnRow({ request, env, url, params: [game, id] }) {
    const board = boardFor(env, game, id)
    const wanted = period(url)
    await countForNetwork(env.NET_LIMIT, request, env)
    const store = createStore(env.DB)
    const person = await store.findPlayer(await requirePlayer(request))
    const standing = person && (await store.standing({ board, period: wanted, playerId: person.id, now: now() }))
    return reply(200, standing ?? { rank: null })
  }

  async function putPlayer({ request, env }) {
    const conn = await countWrite(request, env)
    const keyHash = await requirePlayer(request)
    const { handle: text, fresh = false } = await readBody(request, ['handle'], ['fresh'])
    if (typeof fresh !== 'boolean') refuse('bad_request')
    const cleaned = cleanHandle(text)
    if (!cleaned.ok) refuse('handle_refused')
    // Any website can put a page in a frame that sends "null", and could then try names from the boards
    // on its visitors. So offline copies always start a new player.
    const offline = request.headers.get('Origin') === 'null'
    const { id, handle, tag, joined } = await createStore(env.DB).setHandle({
      keyHash, handle: cleaned.handle, fold: cleaned.fold, conn, fresh: fresh || offline, now: now()
    })
    return reply(200, { id, handle, tag, joined })
  }

  async function deletePlayer({ request, env }) {
    await countWrite(request, env)
    await createStore(env.DB).forget(await requirePlayer(request))
    return reply(204)
  }

  const routes = [
    ['POST', /^\/v1\/runs$/, postRun],
    ['POST', /^\/v1\/scores$/, postScores],
    ['GET', /^\/v1\/boards\/([a-z0-9-]+)\/([a-z0-9-]+)$/, getBoardRows],
    ['GET', /^\/v1\/boards\/([a-z0-9-]+)\/([a-z0-9-]+)\/me$/, getOwnRow],
    ['PUT', /^\/v1\/player$/, putPlayer],
    ['DELETE', /^\/v1\/player$/, deletePlayer]
  ]

  async function respond(request, env, ctx) {
    const origin = request.headers.get('Origin')
    // Browsers always send an origin with a write, so one without it isn't a game.
    if (origin === null ? request.method !== 'GET' : !allowedOrigin(origin, env)) refuse('origin_refused')
    if (request.method === 'OPTIONS')
      return new Response(null, {
        status: 204,
        headers: {
          'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE',
          'Access-Control-Allow-Headers': 'Authorization, Content-Type',
          'Access-Control-Max-Age': '7200'
        }
      })
    const url = new URL(request.url)
    for (const [method, path, handler] of routes) {
      const match = method === request.method && url.pathname.match(path)
      if (match) return handler({ request, env, ctx, url, params: match.slice(1) })
    }
    return refuse('not_found')
  }

  return {
    async fetch(request, env, ctx) {
      let response
      try {
        response = await respond(request, env, ctx)
      } catch (error) {
        const code = error instanceof Refusal ? error.code : 'unavailable'
        // The name only. Messages can quote the request or the database.
        if (code === 'unavailable') console.error(error?.name ?? 'Error')
        response = reply(STATUS[code], { error: code })
      }
      const origin = request.headers.get('Origin')
      if (origin !== null && allowedOrigin(origin, env)) response.headers.set('Access-Control-Allow-Origin', origin)
      response.headers.set('Vary', 'Origin')
      return response
    },

    async scheduled(event, env) {
      await createStore(env.DB).cleanup(now())
    }
  }
}
