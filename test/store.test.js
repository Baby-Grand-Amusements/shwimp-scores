import { test } from 'node:test'
import assert from 'node:assert/strict'
import { getBoard } from '../boards/index.js'
import { buildCommand } from '../scripts/mod.mjs'
import { createStore } from '../service/src/store.js'
import { freshDb } from './helpers/d1.js'

const cart = getBoard('midnight-zoomies', 'cart-attack')
const coins = getBoard('shwimps-snow-taxi', 'coins')
const ride = getBoard('shwimps-snow-taxi', 'time')

const DAY = 86_400_000
const NOON = Date.UTC(2026, 11, 23, 12) // a Wednesday

async function setup() {
  const db = await freshDb()
  const store = createStore(db)
  let runs = 0
  const join = (keyHash, handle, { conn = `conn-${keyHash}`, fresh = false, now = NOON } = {}) =>
    store.setHandle({ keyHash, handle, fold: handle.toLowerCase(), conn, fresh, now })
  const post = (player, value, { board = cart, now = NOON, runId = `run-${++runs}`, conn = 'c' } = {}) =>
    store.saveRun({ runId, game: board.game, player, conn, scores: [{ board, value }], now })
  const top = (options = {}) => store.top({ board: cart, period: 'today', limit: 10, now: NOON, ...options })
  const setBlocked = (command, id) => db.batch(buildCommand([command, id]).sql.split(';').map((statement) => db.prepare(statement)))
  const count = async (table) => (await db.prepare(`SELECT count(*) AS n FROM ${table}`).first()).n
  return { db, store, join, post, top, count, setBlocked }
}

const brief = (rows) => rows.map(({ rank, handle, value }) => [rank, handle, value])

test('keeps each player’s best and ranks ties by who got there first', async () => {
  const { join, post, top } = await setup()
  const a = await join('a', 'Ann')
  const b = await join('b', 'Bob')
  await post(a, 500, { now: NOON + 1 })
  await post(b, 500, { now: NOON + 2 })
  const { result } = await post(a, 300, { now: NOON + 3 })
  assert.deepEqual(brief(await top()), [[1, 'Ann', 500], [2, 'Bob', 500]])
  assert.deepEqual(result.boards['cart-attack'], { today: 1, week: 1, all: 1, newBest: false })
})

test('board rows carry a public id and a short tag, and nothing private', async () => {
  const { join, post, top } = await setup()
  const ann = await join('a', 'Ann')
  await post(ann, 500)
  assert.deepEqual(await top(), [{ rank: 1, id: ann.id, handle: 'Ann', tag: ann.id.slice(-3).toUpperCase(), value: 500 }])
  assert.match(ann.id, /^[0-9a-f]{16}$/)
})

test('low-is-better boards rank the smallest first', async () => {
  const { join, post, top } = await setup()
  await post(await join('a', 'Ann'), 90_000, { board: ride })
  await post(await join('b', 'Bob'), 60_000, { board: ride })
  assert.deepEqual(brief(await top({ board: ride })), [[1, 'Bob', 60_000], [2, 'Ann', 90_000]])
})

test('one run can post to several boards', async () => {
  const { store, join, top } = await setup()
  const player = await join('a', 'Ann')
  const { result } = await store.saveRun({
    runId: 'r', game: 'shwimps-snow-taxi', player, conn: 'c', now: NOON,
    scores: [{ board: coins, value: 40 }, { board: ride, value: 80_000 }]
  })
  const first = { today: 1, week: 1, all: 1, newBest: true }
  assert.deepEqual(result, { boards: { coins: first, time: first } })
  assert.equal((await top({ board: coins }))[0].value, 40)
  assert.equal((await top({ board: ride }))[0].value, 80_000)
})

test('a run finished after midnight UTC counts for the new day', async () => {
  const { join, post, top } = await setup()
  const player = await join('a', 'Ann')
  const sunday = Date.UTC(2026, 11, 27, 23, 59)
  const monday = Date.UTC(2026, 11, 28, 0, 0, 10)
  await post(player, 900, { now: sunday })
  const { result } = await post(player, 400, { now: monday })
  assert.deepEqual(result.boards['cart-attack'], { today: 1, week: 1, all: 1, newBest: false })
  assert.equal((await top({ now: monday }))[0].value, 400)
  assert.equal((await top({ now: monday, period: 'week' }))[0].value, 400)
  assert.equal((await top({ now: monday, period: 'all' }))[0].value, 900)
  assert.equal((await top({ now: sunday }))[0].value, 900)
})

test('repeating a run returns the first answer and stores nothing new', async () => {
  const { join, post, top, count } = await setup()
  const ann = await join('a', 'Ann')
  const first = await post(ann, 500, { runId: 'same' })
  await post(await join('b', 'Bob'), 700)
  assert.deepEqual(await post(ann, 9_000, { runId: 'same', now: NOON + 5 }), first)
  assert.deepEqual(brief(await top()), [[1, 'Bob', 700], [2, 'Ann', 500]])
  assert.equal(await count('runs'), 2)
})

test('another player reusing a run id gets ticket_used', async () => {
  const { join, post, top } = await setup()
  await post(await join('a', 'Ann'), 500, { runId: 'same' })
  assert.deepEqual(await post(await join('b', 'Bob'), 700, { runId: 'same' }), { error: 'ticket_used' })
  assert.deepEqual(brief(await top()), [[1, 'Ann', 500]])
})

test('two simultaneous saves of one run both get the same answer', async () => {
  const { join, post } = await setup()
  const ann = await join('a', 'Ann')
  const [one, two] = await Promise.all([post(ann, 500, { runId: 'same' }), post(ann, 500, { runId: 'same' })])
  assert.deepEqual(one, two)
  assert.equal(one.result.boards['cart-attack'].newBest, true)
})

test('a hidden score is replaced by a later, lower one', async () => {
  const { db, join, post, top, store } = await setup()
  const cheat = await join('a', 'Ann')
  await post(cheat, 199_999, { runId: 'fake' })
  await post(await join('b', 'Bob'), 700)
  await db.prepare('UPDATE bests SET hidden = 1 WHERE run_id = ?').bind('fake').run()
  assert.deepEqual(brief(await top()), [[1, 'Bob', 700]])
  const { result } = await post(cheat, 300)
  assert.deepEqual(result.boards['cart-attack'], { today: 2, week: 2, all: 2, newBest: true })
  assert.deepEqual(brief(await top()), [[1, 'Bob', 700], [2, 'Ann', 300]])
  assert.deepEqual(await store.standing({ board: cart, period: 'today', playerId: cheat.id, now: NOON }), { rank: 2, value: 300 })
})

test('a score posted after a hidden one does not bring the hidden one back later', async () => {
  const { db, join, post } = await setup()
  const ann = await join('a', 'Ann')
  await post(ann, 199_999, { runId: 'fake' })
  await db.prepare('UPDATE bests SET hidden = 1 WHERE run_id = ?').bind('fake').run()
  await post(ann, 300)
  assert.deepEqual((await db.prepare('SELECT DISTINCT hidden, earlier FROM bests').all()).results, [{ hidden: 0, earlier: '[]' }])
})

test('blocked players vanish from boards but still get an answer', async () => {
  const { store, join, post, top, setBlocked } = await setup()
  const ann = await join('a', 'Ann')
  const bob = await join('b', 'Bob')
  await post(ann, 900)
  await setBlocked('block', ann.id)
  const { result } = await post(bob, 700)
  assert.equal(result.boards['cart-attack'].today, 1) // Ann no longer counts
  assert.equal((await post(ann, 1_000)).result.boards['cart-attack'].today, 1)
  assert.deepEqual(brief(await top()), [[1, 'Bob', 700]])
  assert.deepEqual(await store.standing({ board: cart, period: 'today', playerId: ann.id, now: NOON }), { rank: 1, value: 1_000 })
  assert.equal((await store.findPlayer('a')).blocked, true)
  await post(ann, 1_100, { now: NOON + DAY }) // a row that didn't exist when they were blocked
  assert.deepEqual(brief(await top({ now: NOON + DAY })), [])
  await setBlocked('unblock', ann.id)
  assert.deepEqual(brief(await top({ now: NOON + DAY })), [[1, 'Ann', 1_100]])
})

test('rank stops counting at 1,000', async () => {
  const { db, store, join, post } = await setup()
  await db.batch([
    db.prepare(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 1005)
      INSERT INTO people (id, handle, fold, owner_key, created_at) SELECT 'p' || i, 'P' || i, 'p' || i, 'k' || i, 0 FROM n`),
    db.prepare(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 1005)
      INSERT INTO bests (board_key, period, person_id, value, sort_value, achieved_at, run_id)
      SELECT 'midnight-zoomies/cart-attack@1', 'all', 'p' || i, 1000 + i, -1000 - i, 0, 's' || i FROM n`)
  ])
  const ann = await join('a', 'Ann')
  const { result } = await post(ann, 60)
  assert.deepEqual(result.boards['cart-attack'], { today: 1, week: 1, all: 1001, newBest: true })
  const standing = (playerId) => store.standing({ board: cart, period: 'all', playerId, now: NOON })
  assert.equal((await standing(ann.id)).rank, 1001)
  assert.equal((await standing('p6')).rank, 1000)
})

test('counting a rank reads one row for each player ahead, because D1 bills by rows read', async () => {
  const { db, store, join } = await setup()
  await db.batch([
    db.prepare(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 1005)
      INSERT INTO people (id, handle, fold, owner_key, created_at) SELECT 'p' || i, 'P' || i, 'p' || i, 'k' || i, 0 FROM n`),
    db.prepare(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 1005)
      INSERT INTO bests (board_key, period, person_id, value, sort_value, achieved_at, run_id)
      SELECT 'midnight-zoomies/cart-attack@1', 'all', 'p' || i, 1000 + i, -1000 - i, 0, 's' || i FROM n`)
  ])
  const ann = await join('a', 'Ann')
  let read = 0
  const counting = createStore({
    prepare: (text) => db.prepare(text),
    batch: async (statements) => {
      const results = await db.batch(statements)
      read += results.reduce((sum, { meta }) => sum + meta.rows_read, 0)
      return results
    }
  })
  await counting.saveRun({ runId: 'r', game: cart.game, player: ann, conn: 'c', scores: [{ board: cart, value: 60 }], now: NOON })
  assert.ok(read > 1000 && read < 1100, `${read} rows read`)
  assert.equal((await store.standing({ board: cart, period: 'all', playerId: ann.id, now: NOON })).rank, 1001)
})

test('a player with no score has no standing', async () => {
  const { store, join } = await setup()
  const ann = await join('a', 'Ann')
  assert.equal(await store.standing({ board: cart, period: 'today', playerId: ann.id, now: NOON }), null)
})

test('raising the season starts an empty board', async () => {
  const { join, post, top } = await setup()
  await post(await join('a', 'Ann'), 500)
  assert.deepEqual(await top({ board: { ...cart, season: 2 } }), [])
  assert.equal((await top()).length, 1)
})

test('new browser, same handle, same connection joins the old player', async () => {
  const { store, join, post, top } = await setup()
  const old = await join('a', 'Ann', { conn: 'home' })
  await post(old, 500)
  const again = await join('b', 'ANN', { conn: 'home', now: NOON + DAY })
  assert.equal(again.joined, true)
  assert.equal(again.id, old.id)
  assert.equal(again.handle, 'Ann')
  assert.equal(again.owner, false)
  await post(again, 700)
  assert.deepEqual(brief(await top()), [[1, 'Ann', 700]])
  assert.equal((await store.findPlayer('a')).owner, true)
})

test('a player is also recognised on a connection they only posted from', async () => {
  const { join, post } = await setup()
  const old = await join('a', 'Ann', { conn: 'home' })
  await post(old, 500, { conn: 'cafe' })
  assert.equal((await join('b', 'Ann', { conn: 'cafe' })).id, old.id)
})

test('the same handle from a different connection is a new player', async () => {
  const { join } = await setup()
  const old = await join('a', 'Ann', { conn: 'home' })
  const other = await join('b', 'Ann', { conn: 'school' })
  assert.equal(other.joined, false)
  assert.notEqual(other.id, old.id)
})

test('a different handle from the same connection is a new player', async () => {
  const { join } = await setup()
  const old = await join('a', 'Ann', { conn: 'home' })
  assert.notEqual((await join('b', 'Bob', { conn: 'home' })).id, old.id)
})

test('a connection last seen 31 days ago does not join', async () => {
  const { join } = await setup()
  const old = await join('a', 'Ann', { conn: 'home' })
  assert.notEqual((await join('b', 'Ann', { conn: 'home', now: NOON + 31 * DAY })).id, old.id)
})

test('a new player costs few rows, however many came before them', async () => {
  const { db, join } = await setup()
  const many = 'WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 1500)'
  await db.batch([
    db.prepare(`${many} INSERT INTO people (id, handle, fold, owner_key, conn, created_at) SELECT 'p' || i, 'P', 'p' || i, 'k' || i, 'home', ?1 FROM n`).bind(NOON),
    db.prepare(`${many} INSERT INTO connections (conn, person_id, seen_at) SELECT 'home', 'p' || i, ?1 FROM n`).bind(NOON),
    // A popular name, used elsewhere.
    db.prepare(`${many} INSERT INTO people (id, handle, fold, owner_key, conn, created_at) SELECT 'c' || i, 'Cat', 'cat', 'd' || i, 'x' || i, ?1 FROM n`).bind(NOON)
  ])
  let read = 0
  const count = ({ meta }) => { read += meta.rows_read }
  const watched = (statement) => ({
    statement,
    bind: (...values) => watched(statement.bind(...values)),
    first: async () => {
      const result = await statement.all()
      count(result)
      return result.results[0] ?? null
    }
  })
  const store = createStore({
    prepare: (text) => watched(db.prepare(text)),
    batch: async (list) => {
      const results = await db.batch(list.map(({ statement }) => statement))
      results.forEach(count)
      return results
    }
  })
  for (const [keyHash, fold] of [['a', 'ann'], ['b', 'cat']]) {
    read = 0
    await store.setHandle({ keyHash, handle: fold, fold, conn: 'home', fresh: false, now: NOON })
    assert.ok(read < 500, `${fold}: ${read} rows read`)
  }
  const [flags] = (await db.prepare("SELECT sum(flagged) AS n FROM people WHERE owner_key IN ('a', 'b')").all()).results
  assert.equal(flags.n, 2) // far more than eight that day
  assert.equal((await join('e', 'P7', { conn: 'home' })).id, 'p7')
})

test('fresh: true never joins', async () => {
  const { join } = await setup()
  const old = await join('a', 'Ann', { conn: 'home' })
  const other = await join('b', 'Ann', { conn: 'home', fresh: true })
  assert.equal(other.joined, false)
  assert.notEqual(other.id, old.id)
})

test('a joined browser that changes handle becomes a new player and leaves the old name alone', async () => {
  const { store, join, post, top } = await setup()
  const old = await join('a', 'Ann', { conn: 'home' })
  await post(old, 500)
  await join('b', 'Ann', { conn: 'home' })
  const changed = await join('b', 'Zed', { conn: 'home' })
  assert.equal(changed.joined, false)
  assert.equal(changed.owner, true)
  assert.notEqual(changed.id, old.id)
  assert.equal((await store.findPlayer('b')).id, changed.id)
  assert.equal((await store.findPlayer('a')).handle, 'Ann')
  assert.deepEqual(brief(await top()), [[1, 'Ann', 500]])
})

test('a joined browser that picks the same handle again stays joined', async () => {
  const { join } = await setup()
  const old = await join('a', 'Ann', { conn: 'home' })
  await join('b', 'Ann', { conn: 'home' })
  const again = await join('b', 'ann', { conn: 'home' })
  assert.deepEqual([again.id, again.joined, again.handle], [old.id, true, 'Ann'])
})

test('an owner’s rename shows on existing rows', async () => {
  const { join, post, top } = await setup()
  const ann = await join('a', 'Ann')
  await post(ann, 500)
  const renamed = await join('a', 'Annie')
  assert.equal(renamed.id, ann.id)
  assert.deepEqual(brief(await top()), [[1, 'Annie', 500]])
})

test('two simultaneous first handles from one browser make one player', async () => {
  const { join, count } = await setup()
  const [one, two] = await Promise.all([join('a', 'Ann'), join('a', 'Ann')])
  assert.equal(one.id, two.id)
  assert.equal(await count('people'), 1)
})

test('the ninth new player from one connection in a day is flagged, and still listed', async () => {
  const { db, join, post, top } = await setup()
  const players = []
  for (let i = 1; i <= 9; i++) players.push(await join(`k${i}`, `Cat ${'abcdefghi'[i - 1]}`, { conn: 'school', now: NOON + i }))
  const flagged = async () => (await db.prepare('SELECT handle FROM people WHERE flagged = 1').all()).results.map((row) => row.handle)
  assert.deepEqual(await flagged(), ['Cat i'])
  await post(players[8], 500)
  assert.equal((await top()).length, 1)
  await join('k10', 'Cat j', { conn: 'school', now: NOON + 2 * DAY })
  assert.deepEqual(await flagged(), ['Cat i'])
})

test('forget: an owner removes the player everywhere', async () => {
  const { store, join, post, top, count } = await setup()
  const ann = await join('a', 'Ann', { conn: 'home' })
  await join('b', 'Ann', { conn: 'home' })
  await post(ann, 500, { runId: 'same' })
  await post(await join('z', 'Zed'), 300)
  await store.forget('a')
  assert.deepEqual(brief(await top()), [[1, 'Zed', 300]])
  assert.equal(await store.findPlayer('a'), null)
  assert.equal(await store.findPlayer('b'), null)
  assert.deepEqual([await count('people'), await count('browsers')], [1, 1])
  assert.deepEqual(await count(`connections WHERE person_id = '${ann.id}'`), 0)
})

test('forgetting a player does not make their old tickets usable again', async () => {
  const { store, join, post, db } = await setup()
  await post(await join('a', 'Ann'), 500, { runId: 'same' })
  await store.forget('a')
  assert.deepEqual(await post(await join('a', 'Ann'), 500, { runId: 'same' }), { error: 'ticket_used' })
  const run = await db.prepare('SELECT person_id, scores, result FROM runs').first()
  assert.deepEqual({ ...run }, { person_id: null, scores: null, result: null })
})

test('forget: a joined browser only detaches', async () => {
  const { store, join, post, top } = await setup()
  await post(await join('a', 'Ann', { conn: 'home' }), 500)
  await join('b', 'Ann', { conn: 'home' })
  await store.forget('b')
  assert.equal(await store.findPlayer('b'), null)
  assert.equal((await store.findPlayer('a')).handle, 'Ann')
  assert.equal((await top()).length, 1)
})

test('forgetting an unknown browser does nothing', async () => {
  const { store, join, count } = await setup()
  await join('a', 'Ann')
  await store.forget('nobody')
  assert.equal(await count('people'), 1)
})

test('cleanup removes old runs, connection hashes, daily and weekly rows, and keeps all-time', async () => {
  const { db, store, join, post, count } = await setup()
  const ann = await join('a', 'Ann', { conn: 'home' })
  await post(ann, 500, { conn: 'home' })
  const periods = async () =>
    (await db.prepare('SELECT period FROM bests ORDER BY period').all()).results.map((row) => row.period)
  const conn = async () => (await db.prepare('SELECT conn FROM people').first()).conn

  await store.cleanup(NOON + 7 * DAY - 1)
  assert.equal(await count('runs'), 1)
  await store.cleanup(NOON + 7 * DAY + 1)
  assert.equal(await count('runs'), 0)

  await store.cleanup(NOON + 14 * DAY)
  assert.deepEqual(await periods(), ['all', 'd:2026-12-23', 'w:2026-12-21'])
  await store.cleanup(NOON + 15 * DAY)
  assert.deepEqual(await periods(), ['all', 'w:2026-12-21'])

  await store.cleanup(NOON + 30 * DAY - 1)
  assert.deepEqual([await count('connections'), await conn()], [1, 'home'])
  await store.cleanup(NOON + 30 * DAY + 1)
  assert.deepEqual([await count('connections'), await conn()], [0, null])

  await store.cleanup(Date.UTC(2027, 1, 15)) // eight weeks after that Monday
  assert.deepEqual(await periods(), ['all', 'w:2026-12-21'])
  await store.cleanup(Date.UTC(2027, 1, 22))
  assert.deepEqual(await periods(), ['all'])
  assert.equal(await count('people'), 1)
})
