import { test } from 'node:test'
import assert from 'node:assert/strict'
import { startService, withinOneMinute } from './helpers/service.js'

const NOON = Date.UTC(2026, 11, 23, 12)
const GAMES = 'https://dills122.github.io'
const key = (n) => n.toString(16).padStart(32, '0')

async function setup(t, options) {
  const service = await startService({ now: NOON, ...options })
  t.after(() => service.close())

  async function call(method, path, { body, player, origin = GAMES, ip = '203.0.113.5', headers = {} } = {}) {
    const response = await fetch(service.url + path, {
      method,
      headers: {
        'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/140.0.0.0 Safari/537.36',
        'cf-connecting-ip': ip,
        ...(origin && { origin }),
        ...(player && { authorization: `Player ${key(player)}` }),
        ...(body !== undefined && { 'content-type': 'application/json' }),
        ...headers
      },
      body: body === undefined || typeof body === 'string' ? body : JSON.stringify(body)
    })
    const text = await response.text()
    return { status: response.status, headers: response.headers, text, body: text ? JSON.parse(text) : null }
  }

  const ticket = async (game = 'demo', options) => (await call('POST', '/v1/runs', { body: { game }, ...options })).body.ticket
  const name = (player, handle, options) => call('PUT', '/v1/player', { player, body: { handle }, ...options })
  async function play(player, scores, { game = 'demo', seconds = 60, ...options } = {}) {
    const issued = await ticket(game, options)
    await service.advance(seconds * 1000)
    return call('POST', '/v1/scores', { player, body: { ticket: issued, scores }, ...options })
  }
  return { ...service, call, ticket, name, play }
}

const outcome = ({ status, body }) => [status, body?.error]

test('a full run: ticket, handle, score, board, own row', async (t) => {
  const { call, ticket, name, advance } = await setup(t)
  const started = await call('POST', '/v1/runs', { body: { game: 'midnight-zoomies' } })
  assert.equal(started.status, 201)
  assert.deepEqual(Object.keys(started.body), ['ticket'])

  const named = await name(1, '  Tuna  Queen ')
  assert.equal(named.status, 200)
  const { id, tag } = named.body
  assert.deepEqual(named.body, { id, handle: 'Tuna Queen', tag, joined: false })

  await advance(40_000)
  const posted = await call('POST', '/v1/scores', { player: 1, body: { ticket: started.body.ticket, scores: { 'cart-attack': 18_450 } } })
  assert.equal(posted.status, 200)
  assert.deepEqual(posted.body, { boards: { 'cart-attack': { today: 1, week: 1, all: 1, newBest: true } } })

  const board = await call('GET', '/v1/boards/midnight-zoomies/cart-attack')
  assert.equal(board.status, 200)
  assert.deepEqual(board.body, {
    board: { name: 'Cart Attack', format: 'points', better: 'high' },
    rows: [{ rank: 1, id, handle: 'Tuna Queen', tag, value: 18_450 }]
  })

  const me = '/v1/boards/midnight-zoomies/cart-attack/me?period=all'
  assert.deepEqual((await call('GET', me, { player: 1 })).body, { rank: 1, value: 18_450 })
  assert.deepEqual((await call('GET', me, { player: 2 })).body, { rank: null })
  assert.deepEqual(outcome(await call('GET', me)), [401, 'key_required'])
  assert.ok(await ticket())
})

test('board details include units and labels', async (t) => {
  const { call } = await setup(t)
  assert.equal((await call('GET', '/v1/boards/demo/count')).body.board.unit, 'cleared')
  assert.equal((await call('GET', '/v1/boards/demo/stage')).body.board.labels[1], 'Mire')
})

test('posting without a handle returns handle_required and leaves the ticket usable', async (t) => {
  const { call, ticket, name, advance } = await setup(t)
  const issued = await ticket()
  await advance(60_000)
  const post = () => call('POST', '/v1/scores', { player: 1, body: { ticket: issued, scores: { points: 500 } } })
  assert.deepEqual(outcome(await post()), [409, 'handle_required'])
  await name(1, 'Ann')
  assert.equal((await post()).status, 200)
})

test('one ticket posts to two boards; if either value is refused, neither is stored', async (t) => {
  const { play, name, db } = await setup(t)
  await name(1, 'Ann')
  const refused = await play(1, { coins: 40, time: 5 }, { game: 'shwimps-snow-taxi' })
  assert.deepEqual(outcome(refused), [422, 'score_refused'])
  assert.equal((await db.prepare('SELECT count(*) AS n FROM bests').first()).n, 0)
  const both = await play(1, { coins: 40, time: 55_000 }, { game: 'shwimps-snow-taxi' })
  assert.deepEqual(Object.keys(both.body.boards), ['coins', 'time'])
})

test('a run shorter than the game allows is refused', async (t) => {
  const { play, name } = await setup(t)
  await name(1, 'Ann')
  assert.deepEqual(outcome(await play(1, { classic: 500 }, { game: 'midnight-zoomies', seconds: 54 })), [422, 'score_refused'])
  assert.equal((await play(1, { classic: 500 }, { game: 'midnight-zoomies', seconds: 55 })).status, 200)
})

test('refuses reused, expired, altered and wrong-game tickets', async (t) => {
  const { call, ticket, name, advance } = await setup(t)
  await name(1, 'Ann')
  await name(2, 'Bob', { ip: '203.0.113.6' })
  const issued = await ticket()
  await advance(60_000)
  const post = (player, options = {}) =>
    call('POST', '/v1/scores', { player, body: { ticket: issued, scores: { points: 500 }, ...options } })
  const first = await post(1)
  assert.equal(first.status, 200)
  assert.deepEqual((await post(1)).body, first.body) // a retry gets the original answer
  assert.deepEqual(outcome(await post(2)), [409, 'ticket_used'])
  const altered = (issued[0] === 'a' ? 'b' : 'a') + issued.slice(1)
  assert.deepEqual(outcome(await post(1, { ticket: altered })), [422, 'ticket_invalid'])
  assert.deepEqual(outcome(await post(1, { scores: { 'cart-attack': 500 } })), [404, 'not_found'])
  await advance(86_400_000)
  assert.deepEqual(outcome(await post(1)), [410, 'ticket_expired'])
})

test('refuses unknown boards, extra fields, non-JSON, arrays and bodies over 2,048 bytes', async (t) => {
  const { call, ticket } = await setup(t)
  const issued = await ticket()
  const refused = [
    ['POST', '/v1/runs', { game: 'nope' }, 404, 'not_found'],
    ['POST', '/v1/runs', { game: 'constructor' }, 404, 'not_found'],
    ['POST', '/v1/runs', { game: 'demo', extra: 1 }, 400, 'bad_request'],
    ['POST', '/v1/runs', { game: 7 }, 400, 'bad_request'],
    ['POST', '/v1/runs', {}, 400, 'bad_request'],
    ['POST', '/v1/runs', 'not json', 400, 'bad_request'],
    ['POST', '/v1/runs', '', 400, 'bad_request'],
    ['POST', '/v1/runs', 'null', 400, 'bad_request'],
    ['POST', '/v1/runs', ['demo'], 400, 'bad_request'],
    ['POST', '/v1/runs', { game: 'demo', pad: 'x'.repeat(2048) }, 413, 'too_large'],
    ['POST', '/v1/scores', { ticket: issued, scores: {} }, 400, 'bad_request'],
    ['POST', '/v1/scores', { ticket: issued, scores: [1] }, 400, 'bad_request'],
    ['POST', '/v1/scores', { ticket: issued, scores: { points: '500' } }, 422, 'score_refused'],
    ['POST', '/v1/scores', { ticket: issued, scores: { nope: 500 } }, 404, 'not_found'],
    ['POST', '/v1/scores', { ticket: issued }, 400, 'bad_request'],
    ['PUT', '/v1/player', { handle: 'Ann', fresh: 'yes' }, 400, 'bad_request'],
    ['PUT', '/v1/player', { handle: 'shit' }, 422, 'handle_refused'],
    ['PUT', '/v1/player', { handle: 7 }, 422, 'handle_refused'],
    ['GET', '/v1/boards/demo/nope', undefined, 404, 'not_found'],
    ['GET', '/v1/boards/demo/points?period=year', undefined, 400, 'bad_request'],
    ['GET', '/v1/boards/demo/points?limit=0', undefined, 400, 'bad_request'],
    ['GET', '/v1/boards/demo/points?limit=51', undefined, 400, 'bad_request'],
    ['GET', '/v1/boards/demo/points?limit=1e1', undefined, 400, 'bad_request'],
    ['GET', '/v1/nope', undefined, 404, 'not_found'],
    ['GET', '/', undefined, 404, 'not_found'],
    ['PATCH', '/v1/player', {}, 404, 'not_found']
  ]
  let player = 100
  for (const [method, path, body, status, error] of refused) {
    const response = await call(method, path, { body, player: ++player })
    assert.deepEqual([...outcome(response), Object.keys(response.body)], [status, error, ['error']], `${method} ${path} ${JSON.stringify(body)?.slice(0, 60)}`)
  }
})

test('a body is cut off by its real size, whatever Content-Length says', async (t) => {
  const { url } = await setup(t)
  let sent = 0
  const body = new ReadableStream({
    pull(controller) {
      if (++sent > 10) return controller.close()
      controller.enqueue(new TextEncoder().encode('x'.repeat(1000)))
    }
  })
  const response = await fetch(`${url}/v1/runs`, { method: 'POST', duplex: 'half', body, headers: { origin: GAMES } })
  assert.equal(response.status, 413)
})

test('writes need a valid player key, and it is only read from the header', async (t) => {
  const { call } = await setup(t)
  const body = { handle: 'Ann' }
  for (const authorization of [undefined, 'Player short', `Bearer ${key(1)}`, `Player ${key(1).toUpperCase().replace('0', 'A')}`])
    assert.deepEqual(outcome(await call('PUT', '/v1/player', { body, headers: authorization ? { authorization } : {} })), [401, 'key_required'])
  assert.deepEqual(outcome(await call('PUT', `/v1/player?key=${key(1)}`, { body })), [401, 'key_required'])
  assert.deepEqual(outcome(await call('DELETE', '/v1/player')), [401, 'key_required'])
})

test('allows https://dills122.github.io, https://shwimp.dev and null; refuses https://evil.test', async (t) => {
  const { call } = await setup(t)
  const board = '/v1/boards/demo/points'
  for (const origin of ['https://dills122.github.io', 'https://shwimp.dev', 'null', 'http://localhost:4000', 'http://127.0.0.1:4000']) {
    const response = await call('GET', board, { origin })
    assert.equal(response.status, 200, origin)
    assert.equal(response.headers.get('access-control-allow-origin'), origin)
    assert.match(response.headers.get('vary'), /origin/i)
    assert.equal(response.headers.get('access-control-allow-credentials'), null)
  }
  for (const origin of ['https://evil.test', 'https://shwimp.dev.evil.test', 'http://shwimp.dev', 'http://localhost.evil.test', 'https://dills122.github.io:444']) {
    const response = await call('GET', board, { origin })
    assert.deepEqual(outcome(response), [403, 'origin_refused'], origin)
    assert.equal(response.headers.get('access-control-allow-origin'), null)
    assert.equal((await call('POST', '/v1/runs', { origin, body: { game: 'demo' } })).status, 403)
    assert.equal((await call('OPTIONS', '/v1/runs', { origin })).status, 403)
  }
  assert.equal((await call('GET', board, { origin: null })).status, 200)
  assert.deepEqual(outcome(await call('POST', '/v1/runs', { origin: null, body: { game: 'demo' } })), [403, 'origin_refused'])
})

test('localhost is only allowed in development', async (t) => {
  const { call } = await setup(t, { dev: false })
  const board = '/v1/boards/midnight-zoomies/classic'
  assert.equal((await call('GET', board)).status, 200)
  assert.equal((await call('GET', board, { origin: 'http://localhost:4000' })).status, 403)
})

test('preflight allows Authorization and Content-Type for 7200 seconds', async (t) => {
  const { call } = await setup(t)
  const response = await call('OPTIONS', '/v1/player')
  assert.equal(response.status, 204)
  const header = (name) => response.headers.get(name)
  assert.equal(header('access-control-allow-origin'), GAMES)
  assert.match(header('access-control-allow-headers'), /authorization/i)
  assert.match(header('access-control-allow-headers'), /content-type/i)
  for (const method of ['GET', 'POST', 'PUT', 'DELETE']) assert.ok(header('access-control-allow-methods').includes(method))
  assert.equal(header('access-control-max-age'), '7200')
})

test('errors can be read by an allowed page', async (t) => {
  const { call } = await setup(t)
  const response = await call('GET', '/v1/boards/demo/nope')
  assert.equal(response.headers.get('access-control-allow-origin'), GAMES)
})

test('a cached board carries the caller’s own CORS header, not the first caller’s', async (t) => {
  const { call } = await setup(t)
  for (const origin of [GAMES, 'https://shwimp.dev', 'null'])
    assert.equal((await call('GET', '/v1/boards/demo/points', { origin })).headers.get('access-control-allow-origin'), origin)
})

test('a board response is reused for 15 seconds and never includes keys, hashes or connection data', async (t) => {
  const { call, name, play, db, advance } = await setup(t)
  const { id } = (await name(1, 'Ann')).body
  await play(1, { points: 500 })
  const board = async (query = '') => call('GET', `/v1/boards/demo/points${query}`)
  const first = await board()
  assert.equal(first.body.rows[0].handle, 'Ann')
  await db.prepare('UPDATE people SET handle = ?').bind('Changed').run()
  await advance(5_000)
  assert.equal((await board()).body.rows[0].handle, 'Ann')
  assert.equal((await board('?limit=5')).body.rows[0].handle, 'Ann')
  await advance(15_000)
  assert.equal((await board()).body.rows[0].handle, 'Changed')

  const person = await db.prepare('SELECT owner_key, conn FROM people').first()
  for (const secret of [key(1), person.owner_key, person.conn, '203.0.113.5']) assert.ok(!first.text.includes(secret))
  assert.deepEqual(Object.keys(first.body.rows[0]), ['rank', 'id', 'handle', 'tag', 'value'])
  assert.equal(first.body.rows[0].id, id)
})

test('a posted score shows on the board straight away', async (t) => {
  const { call, name, play } = await setup(t)
  await name(1, 'Ann')
  await play(1, { points: 500 })
  const rows = async (period) => (await call('GET', `/v1/boards/demo/points?period=${period}`)).body.rows
  for (const period of ['today', 'week', 'all']) assert.equal((await rows(period))[0].value, 500)
  await play(1, { points: 900 }, { seconds: 1 })
  for (const period of ['today', 'week', 'all']) assert.equal((await rows(period))[0].value, 900)
})

test('limit picks how many rows come back, ten by default', async (t) => {
  const { call, db } = await setup(t)
  const people = Array.from({ length: 12 }, (_, i) => `p${i}`)
  await db.batch(people.flatMap((id, i) => [
    db.prepare("INSERT INTO people (id, handle, fold, owner_key, created_at) VALUES (?1, ?1, ?1, ?1, 0)").bind(id),
    db.prepare("INSERT INTO bests (board_key, period, person_id, value, sort_value, achieved_at, run_id) VALUES ('demo/points@1', 'all', ?1, ?2, -?2, 0, ?1)").bind(id, 100 - i)
  ]))
  const rows = async (query) => (await call('GET', `/v1/boards/demo/points?period=all${query}`)).body.rows
  assert.equal((await rows('')).length, 10)
  assert.equal((await rows('&limit=3')).length, 3)
  assert.equal((await rows('&limit=50')).length, 12)
})

test('the 13th write in a minute from one player gets slow_down', async (t) => {
  const { name, call } = await setup(t)
  await withinOneMinute(10)
  for (let i = 1; i <= 12; i++) assert.equal((await name(1, 'Ann')).status, 200, `write ${i}`)
  assert.deepEqual(outcome(await name(1, 'Ann')), [429, 'slow_down'])
  assert.equal((await name(2, 'Bob')).status, 200)
  assert.equal((await call('GET', '/v1/boards/demo/points', { player: 1 })).status, 200)
})

test('the 121st write in a minute from one connection gets slow_down, and others carry on', async (t) => {
  const { call } = await setup(t)
  await withinOneMinute(10)
  // Refused for having no key, but still counted.
  const write = (ip) => call('POST', '/v1/scores', { ip, body: {} })
  for (let i = 1; i <= 120; i++) assert.equal((await write('203.0.113.5')).status, 401, `write ${i}`)
  assert.deepEqual(outcome(await write('203.0.113.5')), [429, 'slow_down'])
  assert.equal((await write('203.0.113.9')).status, 401)
})

test('a class of 35 on one connection can choose names, post and start again within a minute', async (t) => {
  const { call, ticket, name, advance } = await setup(t)
  const pupils = Array.from({ length: 35 }, (_, index) => index + 1)
  const tickets = []
  for (const pupil of pupils) tickets[pupil] = await ticket()
  await advance(40_000)
  for (const pupil of pupils) {
    assert.equal((await name(pupil, `Pupil ${pupil}`)).status, 200, `name ${pupil}`)
    const posted = await call('POST', '/v1/scores', { player: pupil, body: { ticket: tickets[pupil], scores: { points: 100 + pupil } } })
    assert.equal(posted.status, 200, `post ${pupil}`)
    assert.equal((await call('GET', '/v1/boards/demo/points/me', { player: pupil })).status, 200, `own row ${pupil}`)
    assert.ok(await ticket(), `next run ${pupil}`)
  }
})

test('one network can’t get around the limits by changing its browser name', async (t) => {
  const { call } = await setup(t)
  await withinOneMinute(10)
  const agents = ['Edg/1', 'OPR/1', 'Firefox/1', 'Chrome/1', 'Safari/1'].map((browser) => ({ 'user-agent': `(Windows) ${browser}` }))
  const own = (i, ip) => call('GET', '/v1/boards/demo/points/me', { player: 1, ip, headers: agents[i % agents.length] })
  for (let i = 1; i <= 300; i++) assert.equal((await own(i)).status, 200, `read ${i}`)
  assert.deepEqual(outcome(await own(0)), [429, 'slow_down'])
  assert.deepEqual(outcome(await call('POST', '/v1/scores', { body: {}, headers: agents[1] })), [429, 'slow_down'])
  assert.equal((await own(0, '203.0.113.9')).status, 200)
  assert.equal((await call('GET', '/v1/boards/demo/points')).status, 200) // cached, so not counted
})

test('starting runs has its own limit of 600 a minute for each network', async (t) => {
  const { call } = await setup(t)
  await withinOneMinute(10)
  const start = (ip) => call('POST', '/v1/runs', { ip, body: { game: 'demo' } })
  for (let i = 0; i < 24; i++)
    for (const { status } of await Promise.all(Array.from({ length: 25 }, () => start()))) assert.equal(status, 201)
  assert.deepEqual(outcome(await start()), [429, 'slow_down'])
  assert.equal((await start('203.0.113.9')).status, 201)
  assert.equal((await call('POST', '/v1/scores', { body: {} })).status, 401)
})

test('clearing browser data and typing the same handle rejoins the player, unless fresh is set', async (t) => {
  const { name, call } = await setup(t)
  const first = (await name(1, 'Ann')).body
  const again = (await name(2, 'ann')).body
  assert.deepEqual([again.id, again.joined], [first.id, true])
  const sibling = (await call('PUT', '/v1/player', { player: 3, body: { handle: 'Ann', fresh: true } })).body
  assert.equal(sibling.joined, false)
  assert.notEqual(sibling.id, first.id)
})

test('a page without an address can’t rejoin a player, because any website can make one', async (t) => {
  const { name } = await setup(t)
  const first = (await name(1, 'Ann')).body
  const other = (await name(2, 'Ann', { origin: 'null' })).body
  assert.equal(other.joined, false)
  assert.notEqual(other.id, first.id)
})

test('forget me removes the player from the board', async (t) => {
  const { name, play, call, advance } = await setup(t)
  await name(1, 'Ann')
  await play(1, { points: 500 })
  const gone = await call('DELETE', '/v1/player', { player: 1 })
  assert.deepEqual([gone.status, gone.text], [204, ''])
  await advance(15_000)
  assert.deepEqual((await call('GET', '/v1/boards/demo/points')).body.rows, [])
  assert.equal((await call('DELETE', '/v1/player', { player: 1 })).status, 204) // asking twice is fine
})

test('database failure returns 503 unavailable with no details', async (t) => {
  const { call, logs } = await setup(t, { migrated: false })
  const responses = [
    await call('GET', '/v1/boards/demo/points'),
    await call('PUT', '/v1/player', { player: 1, body: { handle: 'Ann' } })
  ]
  for (const response of responses) {
    assert.equal(response.status, 503)
    assert.equal(response.text, '{"error":"unavailable"}')
    assert.equal(response.headers.get('access-control-allow-origin'), GAMES)
  }
  const logged = JSON.stringify(logs)
  assert.match(logged, /Error/)
  for (const secret of [key(1), '203.0.113.5', 'Ann', 'no such table']) assert.ok(!logged.includes(secret), secret)
})

test('without a signing secret nothing is signed', async (t) => {
  const { call } = await setup(t, { secret: null })
  assert.deepEqual(outcome(await call('POST', '/v1/runs', { body: { game: 'demo' } })), [503, 'unavailable'])
})

test('demo boards are 404 unless DEV is 1', async (t) => {
  const { call } = await setup(t, { dev: false })
  assert.equal((await call('GET', '/v1/boards/demo/points')).status, 404)
  assert.equal((await call('POST', '/v1/runs', { body: { game: 'demo' } })).status, 404)
  assert.equal((await call('POST', '/v1/runs', { body: { game: 'midnight-zoomies' } })).status, 201)
})

test('scheduled runs cleanup', async (t) => {
  const { name, play, db, advance, scheduled } = await setup(t)
  await name(1, 'Ann')
  await play(1, { points: 500 })
  const runs = async () => (await db.prepare('SELECT count(*) AS n FROM runs').first()).n
  await scheduled()
  assert.equal(await runs(), 1)
  await advance(8 * 86_400_000)
  await scheduled()
  assert.equal(await runs(), 0)
})
