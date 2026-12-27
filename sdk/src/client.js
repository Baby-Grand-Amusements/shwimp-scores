import { formatScore } from '../../shared/format.js'
import { tidyHandle } from '../../shared/handle.js'
import { createApi } from './api.js'
import { boards } from './boards.js'
import { safeStorage } from './storage.js'
import { createPoller } from './watch.js'

const PLAYERS = 'shwimp-scores:v1:players'
const PENDING = 'shwimp-scores:v1:pending:'
const BEST = 'shwimp-scores:v1:best:'

const MOST_PLAYERS = 5
const MOST_WAITING = 20
const TICKET_MS = 5000
const KEEP_MS = 300_000

// The only answers that end a saved run. Anything else might work later, and the device's
// clock is never trusted to say a run is too old.
const FINAL = ['ticket_expired', 'ticket_used', 'ticket_invalid', 'score_refused']

const validKey = (key) => typeof key === 'string' && /^[0-9a-f]{32}$/.test(key)
const newKey = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('')
const fold = (handle) => String(handle).trim().replace(/ +/g, ' ').toLowerCase()

function readTicket(ticket) {
  try {
    const { id, t } = JSON.parse(atob(ticket.split('.')[0].replace(/-/g, '+').replace(/_/g, '/')))
    return typeof id === 'string' ? { id, at: t } : null
  } catch {
    return null
  }
}

export function createScores({
  game,
  url = 'https://scores.shwimp.dev',
  storage,
  fetch = (...args) => globalThis.fetch(...args),
  now = Date.now
}) {
  const store = safeStorage(() => storage ?? globalThis.localStorage)
  const known = Object.prototype.hasOwnProperty.call(boards, game) ? boards[game] : []
  // The service would only refuse a game it doesn't know.
  const request = known.length > 0 ? createApi({ url, fetch }) : async () => ({ ok: false, error: 'offline' })
  const boardOf = (id) => known.find((board) => board.id === id)
  const scores = new EventTarget()
  const pollers = new Map()
  const kept = new Map() // the last answers for boards that nobody is watching now
  const posting = new Map() // ticket id → its request, while one is on the way

  let latest = null
  let newest = null // the run most recently finished
  let current = null // its ticket id, once known
  let naming = null

  if (known.length === 0) console.warn(`ShwimpScores has no boards for "${game}". Scores stay on this device.`)

  const changed = () => scores.dispatchEvent(new Event('change'))
  let shown // the run that "latest" is about
  function show(result) {
    if (shown === newest && result?.status === 'sending' && latest?.status === 'sending') return
    shown = newest
    latest = result
    changed()
  }

  // Players on this browser. Read from storage every time, because other tabs change it too.

  function readPlayers() {
    const saved = store.get(PLAYERS)
    const all = Array.isArray(saved?.list) ? saved.list : []
    const list = all.filter((player) => validKey(player?.key))
    const active = list.indexOf(all[saved?.active])
    return { list, active: active < 0 ? null : list[active] }
  }
  const writePlayers = ({ list, active }) =>
    store.set(PLAYERS, { active: active ? list.indexOf(active) : null, list })

  function use(players, player) {
    player.used = 1 + Math.max(0, ...players.list.map(({ used }) => used || 0))
    players.active = player
  }
  function addPlayer(players) {
    const player = { key: newKey(), id: null, handle: null, tag: null }
    players.list.push(player)
    use(players, player)
    writePlayers(players)
    return player
  }
  const activePlayer = () => readPlayers().active
  function ensurePlayer() {
    const players = readPlayers()
    return players.active ?? addPlayer(players)
  }
  function describe(key, { id, handle, tag, joined }) {
    const players = readPlayers()
    const player = players.list.find((entry) => entry.key === key)
    if (!player) return
    Object.assign(player, { id, handle, tag, joined })
    while (players.list.length > MOST_PLAYERS) {
      const idle = players.list.filter((entry) => entry !== players.active)
      const oldest = idle.reduce((a, b) => ((b.used || 0) < (a.used || 0) ? b : a))
      players.list.splice(players.list.indexOf(oldest), 1)
    }
    writePlayers(players)
  }

  // Runs waiting to be posted, one entry each so that two tabs can't overwrite each other.

  function readRun(id) {
    const run = store.get(PENDING + id)
    return typeof run?.ticket === 'string' && run.scores && validKey(run.key) ? run : null
  }
  const waiting = () =>
    store.names(PENDING)
      .map((name) => ({ id: name.slice(PENDING.length), run: readRun(name.slice(PENDING.length)) }))
      .filter(({ run }) => run)
      .sort((a, b) => (a.run.at || 0) - (b.run.at || 0))
  const dropRun = (id) => store.remove(PENDING + id)
  const canClaim = (id) => id !== null && !posting.has(id) && readRun(id) !== null
  const giveRun = (id, key) => store.set(PENDING + id, { ...readRun(id), key })

  function post(id) {
    if (!posting.has(id)) posting.set(id, send(id).finally(() => posting.delete(id)))
    return posting.get(id)
  }

  async function send(id) {
    const run = readRun(id)
    if (!run) return { status: 'local', reason: 'offline' }
    if (id === current) show({ status: 'sending' })
    const answer = await request('POST', '/v1/scores', { key: run.key, body: { ticket: run.ticket, scores: run.scores } })
    const result = settle(id, run, answer)
    if (id === current) show(result)
    if (result.status === 'posted' && run.game === game) refreshBoards(Object.keys(run.scores))
    return result
  }

  function settle(id, run, { ok, body, error }) {
    if (ok) {
      dropRun(id)
      return { status: 'posted', boards: body.boards }
    }
    if (error === 'handle_required') {
      describe(run.key, { id: null, handle: null, tag: null })
      return { status: 'needs-handle' }
    }
    if (FINAL.includes(error)) {
      dropRun(id)
      return { status: 'refused', reason: error }
    }
    return { status: 'local', reason: error === 'slow_down' ? 'slow_down' : 'offline' }
  }

  // One at a time, the run on screen first. If the service is out of reach the rest can wait.
  async function postWaiting(wanted) {
    const ids = waiting().filter(({ run }) => wanted(run)).map(({ id }) => id)
    if (ids.includes(current)) ids.unshift(...ids.splice(ids.indexOf(current), 1))
    for (const id of ids) if ((await post(id)).status === 'local') return
  }
  const postFor = (key) => postWaiting((run) => run.key === key)

  function start() {
    const asked = request('POST', '/v1/runs', { body: { game }, timeout: TICKET_MS }).then(({ ok, body }) =>
      ok && readTicket(body.ticket) ? body.ticket : null
    )
    let finished
    const run = {
      finish(values) {
        finished ??= finish(run, asked, values).catch(() => ({ status: 'local', reason: 'offline' }))
        return finished
      }
    }
    return run
  }

  async function finish(run, asked, values) {
    newest = run
    current = null
    const answer = (result) => {
      if (newest === run) show(result)
      return result
    }
    const real = Object.entries(values ?? {}).filter(([id, value]) => boardOf(id) && Number.isSafeInteger(value))
    for (const [id, value] of real) keepBest(boardOf(id), value)
    const worthy = real.filter(([id, value]) => value >= boardOf(id).min)
    if (worthy.length === 0) return answer({ status: 'local', reason: real.length > 0 ? 'below_min' : 'bad_value' })

    answer({ status: 'sending' })
    const ticket = await asked
    if (!ticket) return answer({ status: 'local', reason: 'offline' })
    const { id, at } = readTicket(ticket)
    const player = ensurePlayer()
    // Saved before it is sent, so closing the page now doesn't lose it.
    store.set(PENDING + id, { ticket, game, scores: Object.fromEntries(worthy), key: player.key, at })
    waiting().slice(0, -MOST_WAITING).forEach((old) => dropRun(old.id))
    if (newest === run) current = id
    return player.handle ? post(id) : answer({ status: 'needs-handle' })
  }

  const bestName = (board) => `${BEST}${game}/${board.id}@${board.season}`
  function best(id) {
    const board = boardOf(id)
    const value = board && store.get(bestName(board))
    return Number.isSafeInteger(value) ? value : null
  }
  function keepBest(board, value) {
    const old = best(board.id)
    if (old === null || (board.better === 'high' ? value > old : value < old)) store.set(bestName(board), value)
  }

  function setHandle(text) {
    if (naming) return naming.text === text ? naming.answer : naming.answer.then(() => setHandle(text))
    const answer = rename(text).finally(() => {
      naming = null
    })
    naming = { text, answer }
    return answer
  }

  async function rename(text) {
    if (!tidyHandle(text)) return { ok: false, reason: 'format' }
    const { key } = ensurePlayer()
    // Someone else on this browser has this name, so the server must not take us for them.
    const fresh = readPlayers().list.some((player) => player.key !== key && player.handle && fold(player.handle) === fold(text))
    const { ok, body, error } = await request('PUT', '/v1/player', { key, body: { handle: text, ...(fresh && { fresh }) } })
    if (!ok) {
      if (['handle_refused', 'bad_request', 'too_large'].includes(error)) return { ok: false, reason: 'refused' }
      return { ok: false, reason: error === 'slow_down' ? 'slow_down' : 'offline' }
    }
    describe(key, body)
    playersChanged()
    postFor(key)
    return { ok: true }
  }

  // "Someone else playing?" The run that just ended goes with them, unless it is already posted.
  // Returns a function that takes this back, until the new player finishes a run or has a handle.
  function newPlayer() {
    const players = readPlayers()
    const before = players.active
    if (before && !before.handle) return () => {}
    const { key } = addPlayer(players)
    const [run, result, claimed] = [newest, latest, canClaim(current)]
    if (claimed) {
      giveRun(current, key)
      latest = { status: 'needs-handle' }
    }
    playersChanged()
    return () => {
      const { list, active } = readPlayers()
      const index = list.findIndex((player) => player.key === before?.key)
      if (index < 0 || active?.key !== key || active.handle || newest !== run) return
      if (claimed) latest = result
      switchPlayer(index)
    }
  }

  function switchPlayer(index) {
    const players = readPlayers()
    const player = players.list[index]
    if (!player || player === players.active) return
    // A player who never chose a handle isn't kept. Their waiting runs go to the one chosen now.
    const nameless = players.list.filter((entry) => !entry.handle && entry !== player).map((entry) => entry.key)
    players.list = players.list.filter((entry) => !nameless.includes(entry.key))
    use(players, player)
    writePlayers(players)
    for (const { id, run } of waiting()) if (nameless.includes(run.key) && canClaim(id)) giveRun(id, player.key)
    if (canClaim(current)) giveRun(current, player.key)
    playersChanged()
    if (player.handle) postFor(player.key)
  }

  async function forgetMe() {
    const player = activePlayer()
    if (!player) return { ok: true }
    if (player.id) {
      const { ok, error } = await request('DELETE', '/v1/player', { key: player.key })
      if (!ok) return { ok: false, reason: error === 'slow_down' ? 'slow_down' : 'offline' }
    }
    const players = readPlayers()
    players.list = players.list.filter((entry) => entry.key !== player.key)
    if (players.active?.key === player.key) players.active = null
    writePlayers(players)
    for (const { id, run } of waiting()) if (run.key === player.key) dropRun(id)
    latest = null
    playersChanged()
    // A browser that joined an existing player can't delete them, only let go of them.
    return player.joined ? { ok: true, detached: true } : { ok: true }
  }

  // The player would rather keep the last run on this device.
  function skip() {
    if (latest?.status !== 'needs-handle') return
    if (canClaim(current)) dropRun(current)
    show({ status: 'local', reason: 'skipped' })
  }

  async function loadBoard(id, { period = 'today', limit = 10 } = {}, own = true) {
    const path = `/v1/boards/${encodeURIComponent(game)}/${encodeURIComponent(id)}`
    const player = own ? activePlayer() : null
    const [top, mine] = await Promise.all([
      request('GET', `${path}?period=${encodeURIComponent(period)}&limit=${encodeURIComponent(limit)}`),
      player?.id ? request('GET', `${path}/me?period=${encodeURIComponent(period)}`, { key: player.key }) : { ok: true, body: {} }
    ])
    if (!top.ok || !Array.isArray(top.body.rows)) return { rows: [], me: null, offline: true }
    const { rank, value } = mine.ok ? mine.body : {}
    return { rows: top.body.rows, me: rank ? { rank, value } : null, offline: false, sure: mine.ok }
  }

  async function board(id, options) {
    const { rows, me, offline } = await loadBoard(id, options)
    return { rows, me, offline }
  }

  function watch(id, options, callback) {
    const { period = 'today', limit = 10 } = options ?? {}
    const name = JSON.stringify([id, period, limit])
    if (!pollers.has(name)) {
      // The player's own row is only asked for when the board opens, they post, or they change.
      let me = null
      let meFor
      let wanted = 0 // goes up each time the row may have changed, even while a request is on its way
      let had = -1
      const before = kept.get(name)
      kept.delete(name)
      const poller = createPoller({
        now,
        kept: before && now() - before.loadedAt < KEEP_MS ? before : undefined,
        load: async () => {
          const player = activePlayer()?.id ?? null
          const asking = wanted
          const own = meFor !== player || had !== asking
          const { rows, me: mine, offline, sure } = await loadBoard(id, { period, limit }, own)
          if (own && !offline) {
            me = mine
            if (sure) [meFor, had] = [player, asking]
          }
          const row = rows.find((entry) => entry.id === player)
          if (player && row) me = { rank: row.rank, value: row.value }
          return { rows, me: offline ? null : me, offline }
        }
      })
      pollers.set(name, {
        ...poller,
        id,
        ask() {
          wanted++
          poller.refresh()
        }
      })
    }
    const poller = pollers.get(name)
    poller.add(callback)
    return () => {
      if (pollers.get(name) !== poller || poller.remove(callback)) return
      pollers.delete(name)
      const last = poller.keep()
      if (last) kept.set(name, last)
    }
  }

  function refreshBoards(ids) {
    for (const name of kept.keys()) if (!ids || ids.includes(JSON.parse(name)[0])) kept.delete(name)
    for (const poller of pollers.values()) if (!ids || ids.includes(poller.id)) poller.ask()
  }
  function playersChanged() {
    changed()
    refreshBoards()
  }

  Object.assign(scores, {
    start,
    board,
    watch,
    best,
    setHandle,
    newPlayer,
    switchPlayer,
    forgetMe,
    skip,
    info(id) {
      const found = boardOf(id)
      if (!found) return null
      const { name, format, better, unit, labels } = found
      return { name, format, better, unit, labels }
    },
    format: (id, value) => (boardOf(id) ? formatScore(boardOf(id), value) : String(value))
  })
  Object.defineProperties(scores, {
    latest: { get: () => latest },
    player: {
      get() {
        const { id, handle, tag } = activePlayer() ?? {}
        return handle ? { id, handle, tag } : null
      }
    },
    players: {
      get() {
        const { list, active } = readPlayers()
        return list.map((player) => ({ handle: player.handle, active: player === active }))
      }
    }
  })

  globalThis.addEventListener?.('storage', (event) => {
    if (event.key === PLAYERS || event.key === null) playersChanged()
  })

  // Runs saved on an earlier visit, from any of the games. Those of a player without a handle wait.
  Promise.resolve().then(() => {
    const nameless = readPlayers().list.filter((player) => !player.handle).map((player) => player.key)
    return postWaiting((run) => !nameless.includes(run.key))
  })

  return scores
}
