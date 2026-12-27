import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { getBoard } from '../boards/index.js'
import { buildCommand } from '../scripts/mod.mjs'
import { createStore } from '../service/src/store.js'
import { freshDb } from './helpers/d1.js'

const cart = getBoard('midnight-zoomies', 'cart-attack')
const NOON = Date.UTC(2026, 11, 23, 12)
const run = (n) => String(n).padStart(32, '0')

async function setup() {
  const db = await freshDb()
  const store = createStore(db)
  const join = (keyHash, handle) =>
    store.setHandle({ keyHash, handle, fold: handle.toLowerCase(), conn: keyHash, fresh: false, now: NOON })
  const post = (player, value, runId, now = NOON) =>
    store.saveRun({ runId, game: cart.game, player, conn: 'c', scores: [{ board: cart, value }], now })
  const ann = await join('a', 'Ann')
  const bob = await join('b', 'Bob')
  await post(ann, 199_999, run(1), NOON)
  await post(bob, 500, run(2), NOON + 1)
  return {
    db, ann, bob, post, join,
    top: async () => (await store.top({ board: cart, period: 'all', limit: 10, now: NOON })).map((row) => [row.handle, row.value]),
    // Wrangler accepts several statements at once. prepare() takes them one by one.
    exec: async (...argv) => {
      const statements = buildCommand(argv).sql.split(';').map((statement) => db.prepare(statement))
      return (await db.batch(statements))[0].results
    },
    preview: async (...argv) => (await db.prepare(buildCommand(argv).preview).all()).results
  }
}

test('recent lists the latest runs first, with what is needed to act on them', async () => {
  const { exec, ann } = await setup()
  const rows = await exec('recent')
  assert.deepEqual(rows.map((row) => row.handle), ['Bob', 'Ann'])
  assert.deepEqual(rows[1], {
    run: run(1), time: '2026-12-23 12:00:00', game: 'midnight-zoomies', player: ann.id, handle: 'Ann',
    scores: '{"cart-attack":199999}', flagged: 0, blocked: 0
  })
  assert.equal(buildCommand(['recent']).needsConfirm, false)
})

test('flagged lists only flagged players', async () => {
  const { db, exec, bob } = await setup()
  assert.deepEqual(await exec('flagged'), [])
  await db.prepare('UPDATE people SET flagged = 1 WHERE id = ?').bind(bob.id).run()
  assert.deepEqual((await exec('flagged')).map((row) => row.handle), ['Bob'])
})

test('hide removes one run from every period and leaves others alone', async () => {
  const { db, exec, preview, top } = await setup()
  assert.equal((await preview('hide', run(1))).length, 3)
  await exec('hide', run(1))
  assert.deepEqual(await top(), [['Bob', 500]])
  const { results } = await db.prepare('SELECT run_id, hidden, count(*) AS n FROM bests GROUP BY run_id, hidden ORDER BY run_id').all()
  assert.deepEqual(results, [{ run_id: run(1), hidden: 1, n: 3 }, { run_id: run(2), hidden: 0, n: 3 }])
  assert.equal(buildCommand(['hide', run(1)]).needsConfirm, true)
})

test('hide gives a player back the best they had before', async () => {
  const { db, exec, preview, top, bob, post } = await setup()
  await post(bob, 199_998, run(3), NOON + 2) // someone else posting as Bob
  assert.deepEqual(await top(), [['Ann', 199_999], ['Bob', 199_998]])
  assert.deepEqual((await preview('hide', run(3))).map(({ handle, now, after }) => [handle, now, after]), Array(3).fill(['Bob', 199_998, 500]))
  await exec('hide', run(3))
  assert.deepEqual(await top(), [['Ann', 199_999], ['Bob', 500]])
  const { results } = await db.prepare("SELECT DISTINCT sort_value, achieved_at, run_id, hidden, earlier FROM bests WHERE person_id = ?").bind(bob.id).all()
  assert.deepEqual(results, [{ sort_value: -500, achieved_at: NOON + 1, run_id: run(2), hidden: 0, earlier: '[]' }])
})

test('several fakes in a row can be hidden in any order', async () => {
  for (const order of [[3, 4], [4, 3]]) {
    const { exec, top, bob, post } = await setup()
    await post(bob, 150_000, run(3), NOON + 2)
    await post(bob, 160_000, run(4), NOON + 3)
    for (const n of order) await exec('hide', run(n))
    assert.deepEqual(await top(), [['Ann', 199_999], ['Bob', 500]], String(order))
  }
})

test('hiding says when a score leaves the board, and when only an older one is forgotten', async () => {
  const { preview, bob, post } = await setup()
  await post(bob, 900, run(3), NOON + 2)
  const after = async (id) => (await preview('hide', id)).map((row) => row.after)
  assert.deepEqual(await after(run(1)), Array(3).fill('off the board'))
  assert.deepEqual(await after(run(2)), Array(3).fill(900))
})

test('a player keeps only their last ten earlier bests', async () => {
  const { db, bob, post } = await setup()
  for (let i = 1; i <= 15; i++) await post(bob, 500 + i, run(10 + i), NOON + 1 + i)
  const { earlier } = await db.prepare("SELECT earlier FROM bests WHERE person_id = ? AND period = 'all'").bind(bob.id).first()
  assert.deepEqual(JSON.parse(earlier).map(({ value }) => value), [505, 506, 507, 508, 509, 510, 511, 512, 513, 514])
})

test('top lists a board with the ids needed to act on it, however old the scores are', async () => {
  const { db, exec, ann, bob } = await setup()
  await db.prepare('DELETE FROM runs').run() // as the cleanup does after a week
  assert.deepEqual(await exec('top', 'midnight-zoomies', 'cart-attack', 'all'), [
    { value: 199_999, handle: 'Ann', time: '2026-12-23 12:00:00', flagged: 0, player: ann.id, run: run(1) },
    { value: 500, handle: 'Bob', time: '2026-12-23 12:00:00', flagged: 0, player: bob.id, run: run(2) }
  ])
  await exec('block', ann.id)
  await exec('hide', run(2))
  assert.deepEqual(await exec('top', 'midnight-zoomies', 'cart-attack', 'all'), [])
})

test('top shows all time unless told otherwise, and knows today and this week', () => {
  const now = Date.UTC(2026, 11, 23, 12)
  const period = (...words) => buildCommand(['top', 'midnight-zoomies', 'cart-attack', ...words], now).sql.match(/period = '([^']+)'/)[1]
  assert.deepEqual([period(), period('all'), period('today'), period('week')], ['all', 'all', 'd:2026-12-23', 'w:2026-12-21'])
  for (const words of [['nope', 'cart-attack'], ['midnight-zoomies', 'nope'], ['midnight-zoomies'], [], ['midnight-zoomies', 'cart-attack', "x' OR 1"]])
    assert.throws(() => buildCommand(['top', ...words]), /board|period/i, words.join(' '))
})

test('find looks up players by any part of their name, rude or not', async () => {
  const { db, exec, join, ann } = await setup()
  const rude = await join('c', 'Big Shit') // a name the filter would refuse, as if it had slipped through
  const found = (rows) => rows.map(({ player, handle, value, run }) => [player, handle, value, run])
  assert.deepEqual(found(await exec('find', 'big', 'SHIT')), [[rude.id, 'Big Shit', null, null]])
  await db.prepare('DELETE FROM runs').run()
  assert.deepEqual(await exec('find', 'nn'), [
    { player: ann.id, handle: 'Ann', board: 'midnight-zoomies/cart-attack@1', value: 199_999, run: run(1), flagged: 0, blocked: 0 }
  ])
  for (const text of ["x' OR '1'='1", 'a%', 'a;b', '', 'x'.repeat(17), 'é'])
    assert.throws(() => buildCommand(['find', text]), /name/i, text)
  assert.equal(buildCommand(['find', 'a']).needsConfirm, false)
})

test('rename changes one player, and the new name still has to pass the handle check', async () => {
  const { db, exec, preview, top, ann } = await setup()
  assert.deepEqual((await preview('rename', ann.id, 'Cat')).map((row) => row.handle), ['Ann'])
  await exec('rename', ann.id, 'Cat', 'Fan')
  assert.deepEqual(await top(), [['Cat Fan', 199_999], ['Bob', 500]])
  assert.equal((await db.prepare('SELECT fold FROM people WHERE id = ?').bind(ann.id).first()).fold, 'cat fan')
  for (const handle of ['shit', "x' OR '1'='1", 'a', ''])
    assert.throws(() => buildCommand(['rename', ann.id, handle]), /handle/i, handle)
})

test('block and unblock hide and restore one player', async () => {
  const { exec, top, ann } = await setup()
  await exec('block', ann.id)
  assert.deepEqual(await top(), [['Bob', 500]])
  await exec('unblock', ann.id)
  assert.deepEqual(await top(), [['Ann', 199_999], ['Bob', 500]])
})

test('ids that are not exact hex are refused before any SQL is built', () => {
  const player = 'a'.repeat(16)
  const bad = [
    ['hide', player], ['hide', `${run(1)}0`], ['hide', run(1).slice(1)], ['hide', `${run(1).slice(1)}'`], ['hide', `${run(1)}\n`], ['hide'],
    ['block', run(1)], ['block', 'A'.repeat(16)], ['block', "' OR 1=1 --"], ['block'], ['unblock', 'nope'], ['rename', 'nope', 'Cat']
  ]
  for (const argv of bad) assert.throws(() => buildCommand(argv), /id/i, JSON.stringify(argv))
})

test('extra words are refused rather than ignored', () => {
  assert.throws(() => buildCommand(['hide', run(1), run(2)]))
  assert.throws(() => buildCommand(['recent', '50']))
})

test('an unknown command prints usage and exits 1', () => {
  const script = fileURLToPath(new URL('../scripts/mod.mjs', import.meta.url))
  for (const argv of [[], ['nope'], ['constructor'], ['hide', 'nope']]) {
    const { status, stderr } = spawnSync(process.execPath, [script, ...argv], { encoding: 'utf8' })
    assert.equal(status, 1, argv.join(' '))
    assert.match(stderr, /Usage/)
  }
})
