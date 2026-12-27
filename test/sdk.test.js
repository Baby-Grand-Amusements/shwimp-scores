import { test } from 'node:test'
import assert from 'node:assert/strict'
import { brokenStorage, fakeServer, fakeStorage, openPage, pendingIn, settle } from './helpers/page.js'

const setup = async (options) => {
  const server = fakeServer()
  const storage = fakeStorage()
  const page = (more) => openPage({ storage, fetch: server.fetch, ...options, ...more })
  return { server, storage, page, scores: await page() }
}

const play = (scores, values = { points: 500 }) => scores.start().finish(values)
const players = (storage) => JSON.parse(storage.getItem('shwimp-scores:v1:players'))

test('create gives one object per game and page', async () => {
  const { create } = await import('../sdk/src/index.js?page=same')
  const options = { storage: fakeStorage(), fetch: fakeServer().fetch }
  assert.equal(create({ game: 'demo', ...options }), create({ game: 'demo' }))
  assert.notEqual(create({ game: 'demo' }), create({ game: 'midnight-zoomies', ...options }))
})

test('a run for a known player posts and reports its ranks', async () => {
  const { server, storage, scores } = await setup()
  await scores.setHandle('Ann')
  const seen = []
  scores.addEventListener('change', () => seen.push(scores.latest?.status))
  const result = await play(scores)
  assert.deepEqual(result, { status: 'posted', boards: { points: { today: 1, week: 1, all: 1, newBest: true } } })
  assert.deepEqual(scores.latest, result)
  assert.deepEqual(seen, ['sending', 'posted'])
  assert.deepEqual(server.asked('POST /v1/scores')[0].body.scores, { points: 500 })
  assert.equal(server.asked('POST /v1/runs')[0].key, null)
  assert.deepEqual(pendingIn(storage), [])
})

test('a new run says it is being sent even while the last one still is', async () => {
  const { server, scores } = await setup()
  await scores.setHandle('Ann')
  let answer
  server.override = ({ line }) => (line === 'POST /v1/scores' ? new Promise((resolve) => { answer = resolve }) : undefined)
  play(scores)
  await settle()
  const seen = []
  scores.addEventListener('change', () => seen.push(scores.latest?.status))
  play(scores, { points: 600 })
  assert.deepEqual(seen, ['sending'])
  await settle()
  assert.deepEqual(seen, ['sending'])
  answer({ status: 503, body: { error: 'unavailable' } })
})

test('requests go to the production address, with the key only in the header', async () => {
  const { server, storage, scores } = await setup()
  await scores.setHandle('Ann')
  await play(scores)
  await scores.board('points')
  const { key } = players(storage).list[0]
  assert.match(key, /^[0-9a-f]{32}$/)
  for (const { origin, url, body } of server.requests) {
    assert.equal(origin, 'https://scores.shwimp.dev')
    assert.ok(!url.includes(key) && !JSON.stringify(body).includes(key))
  }
  assert.equal(server.asked('POST /v1/scores')[0].key, key)
})

test('start returns at once and finish never rejects: offline, 500, bad JSON, hanging fetch', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const failures = {
    offline: () => { throw new TypeError('Failed to fetch') },
    500: () => ({ status: 500, body: { error: 'unavailable' } }),
    'bad JSON': () => new Response('<h1>Bad gateway</h1>', { status: 502 }),
    'odd JSON': () => new Response('null'),
    hanging: () => new Promise(() => {})
  }
  for (const [name, fail] of Object.entries(failures)) {
    const { server, scores } = await setup()
    await scores.setHandle('Ann')

    server.override = fail
    const run = scores.start()
    assert.equal(typeof run.finish, 'function')
    const noTicket = run.finish({ points: 500 })
    await settle()
    t.mock.timers.tick(5_000)
    assert.deepEqual(await noTicket, { status: 'local', reason: 'offline' }, `${name}: no ticket`)

    server.override = ({ line }) => (line === 'POST /v1/runs' ? undefined : fail())
    const noPost = scores.start().finish({ points: 500 })
    await settle()
    t.mock.timers.tick(8_000)
    assert.deepEqual(await noPost, { status: 'local', reason: 'offline' }, `${name}: no answer`)
    const naming = scores.setHandle('Bob')
    await settle()
    t.mock.timers.tick(8_000)
    assert.deepEqual(await naming, { ok: false, reason: 'offline' }, name)
    const board = scores.board('points')
    await settle()
    t.mock.timers.tick(8_000)
    assert.deepEqual(await board, { rows: [], me: null, offline: true }, name)
  }
})

test('odd arguments are not thrown back at the game', async () => {
  const { scores } = await setup()
  for (const values of [undefined, null, {}, { nope: 5 }, { points: NaN }, { points: 1.5 }, { points: '500' }, { constructor: 5 }])
    assert.equal((await scores.start().finish(values)).status, 'local')
  assert.equal(scores.best('nope'), null)
  assert.equal(scores.info('nope'), null)
  assert.equal(scores.format('nope', 5), '5')
})

test('a game without boards here never bothers the service', async () => {
  const { server, page } = await setup()
  const scores = await page({ game: 'someone-elses-game' })
  assert.equal((await scores.start().finish({ score: 500 })).status, 'local')
  assert.deepEqual(await scores.board('score'), { rows: [], me: null, offline: true })
  assert.deepEqual(await scores.setHandle('Ann'), { ok: false, reason: 'offline' })
  assert.deepEqual(server.requests, [])
})

test('finishing a run twice sends it once', async () => {
  const { server, scores } = await setup()
  await scores.setHandle('Ann')
  const run = scores.start()
  const [one, two] = await Promise.all([run.finish({ points: 500 }), run.finish({ points: 900 })])
  assert.deepEqual(one, two)
  assert.equal(server.asked('POST /v1/scores').length, 1)
})

test('latest is about the newest run, even if an older one is answered later', async () => {
  const { server, scores } = await setup()
  await scores.setHandle('Ann')
  let fail
  server.override = ({ body }) => (body?.scores?.points === 100 ? new Promise((_, reject) => { fail = reject }) : undefined)
  const older = scores.start().finish({ points: 100 })
  await settle()
  assert.equal((await play(scores, { points: 900 })).status, 'posted')
  fail(new Error('dropped'))
  assert.equal((await older).status, 'local')
  assert.equal(scores.latest.status, 'posted')
})

test('a ticket slower than five seconds makes the run local', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { server, storage, scores } = await setup()
  await scores.setHandle('Ann')
  let deliver
  server.override = ({ line }) => (line === 'POST /v1/runs' ? new Promise((resolve) => { deliver = resolve }) : undefined)
  const run = scores.start()
  await settle()
  t.mock.timers.tick(5_000)
  deliver({ status: 201, body: { ticket: 'late.ticket' } })
  await settle()
  assert.equal((await run.finish({ points: 500 })).status, 'local')
  assert.equal(server.asked('POST /v1/scores').length, 0)
  assert.deepEqual(pendingIn(storage), [])
})

test('updates the local best before any network call, respecting high and low boards', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { server, scores, page } = await setup()
  server.override = () => new Promise(() => {})
  assert.equal(scores.best('points'), null)
  scores.start().finish({ points: 500, time: 90_000 })
  assert.deepEqual([scores.best('points'), scores.best('time')], [500, 90_000])
  scores.start().finish({ points: 300, time: 60_000 })
  assert.deepEqual([scores.best('points'), scores.best('time')], [500, 60_000])
  assert.equal((await page()).best('points'), 500)
})

test('scores under a board’s min are not sent; if none are left the run is local', async () => {
  const { server, scores } = await setup()
  await scores.setHandle('Ann')
  await play(scores, { points: 0, time: 5_000 })
  assert.deepEqual(server.asked('POST /v1/scores')[0].body.scores, { time: 5_000 })
  assert.deepEqual(await play(scores, { points: 0 }), { status: 'local', reason: 'below_min' })
  assert.equal(server.asked('POST /v1/scores').length, 1)
})

test('without a handle: needs-handle, then setHandle posts the waiting run once', async () => {
  const { server, storage, scores } = await setup()
  assert.equal(scores.player, null)
  assert.deepEqual(await play(scores), { status: 'needs-handle' })
  assert.equal(server.asked('POST /v1/scores').length, 0)
  assert.equal(pendingIn(storage).length, 1)
  assert.deepEqual(await scores.setHandle('Ann'), { ok: true })
  await settle()
  assert.equal(scores.latest.status, 'posted')
  assert.equal(scores.player.handle, 'Ann')
  assert.equal(server.asked('POST /v1/scores').length, 1)
  assert.deepEqual(pendingIn(storage), [])
})

test('every run that waited for a handle is posted with it', async () => {
  const { server, scores } = await setup()
  await play(scores, { points: 900 })
  await play(scores, { points: 100 })
  await scores.setHandle('Ann')
  await settle()
  assert.deepEqual(server.asked('POST /v1/scores').map(({ body }) => body.scores.points).sort(), [100, 900])
})

test('skipping drops the waiting run and leaves the local best', async () => {
  const { server, storage, scores } = await setup()
  await play(scores)
  scores.skip()
  assert.deepEqual(scores.latest, { status: 'local', reason: 'skipped' })
  assert.deepEqual(pendingIn(storage), [])
  await scores.setHandle('Ann')
  await settle()
  assert.equal(server.asked('POST /v1/scores').length, 0)
  assert.equal(scores.best('points'), 500)
})

test('a refused or slowed-down handle says so and changes nothing', async () => {
  const { server, scores } = await setup()
  await play(scores)
  assert.deepEqual(await scores.setHandle('rude'), { ok: false, reason: 'refused' })
  server.override = () => ({ status: 429, body: { error: 'slow_down' } })
  assert.deepEqual(await scores.setHandle('Ann'), { ok: false, reason: 'slow_down' })
  assert.equal(scores.player, null)
  assert.equal(scores.latest.status, 'needs-handle')
})

test('a handle that breaks the format rules says so without asking the server', async () => {
  const { server, scores } = await setup()
  for (const handle of ['José', 'x', '12345', 'cat1234567', '', '   ', 'x'.repeat(17), 'Дилан', null, undefined])
    assert.deepEqual(await scores.setHandle(handle), { ok: false, reason: 'format' }, String(handle))
  assert.equal(server.requests.length, 0)
  assert.deepEqual(await scores.setHandle('  Tuna   Queen '), { ok: true })
})

test('calling setHandle twice at once sends one request', async () => {
  const { server, scores } = await setup()
  await play(scores)
  const answers = await Promise.all([scores.setHandle('Ann'), scores.setHandle('Ann')])
  await settle()
  assert.deepEqual(answers, [{ ok: true }, { ok: true }])
  assert.equal(server.asked('PUT').length, 1)
  assert.equal(server.asked('POST /v1/scores').length, 1)
})

test('two different handles at once are sent one after the other', async () => {
  const { server, scores } = await setup()
  await Promise.all([scores.setHandle('Ann'), scores.setHandle('Annie')])
  assert.deepEqual(server.asked('PUT').map(({ body }) => body.handle), ['Ann', 'Annie'])
  assert.equal(scores.player.handle, 'Annie')
})

// Leaves one run saved on the device, as if the connection dropped at the end of it.
async function strand({ server, scores }) {
  await scores.setHandle('Ann')
  server.override = ({ line }) => (line === 'POST /v1/scores' ? { status: 503, body: { error: 'unavailable' } } : undefined)
  assert.deepEqual(await play(scores), { status: 'local', reason: 'offline' })
  server.override = null
}

test('two tabs retrying one saved run: both end as posted and the saved run is removed', async () => {
  const context = await setup()
  await strand(context)
  const { server, storage, page } = context
  const before = server.asked('POST /v1/scores').length
  await Promise.all([page(), page()])
  await settle()
  const retries = server.asked('POST /v1/scores').slice(before)
  assert.equal(retries.length, 2)
  assert.equal(retries[0].body.ticket, retries[1].body.ticket)
  assert.deepEqual(pendingIn(storage), [])
})

test('a saved run is retried on the next create(), and dropped only when the server says expired, used, invalid or refused', async () => {
  for (const error of ['unavailable', 'slow_down', 'not_found', 'bad_request', 'ticket_expired', 'ticket_used', 'ticket_invalid', 'score_refused']) {
    const context = await setup()
    await strand(context)
    const { server, storage, page } = context
    server.override = () => ({ status: 400, body: { error } })
    await page()
    await settle()
    const kept = !/^ticket_|^score_/.test(error)
    assert.equal(pendingIn(storage).length, kept ? 1 : 0, error)
    server.override = null
    await page()
    await settle()
    assert.deepEqual(pendingIn(storage), [], error)
  }
})

test('a run saved in one game is retried from another', async () => {
  const context = await setup()
  await strand(context)
  await context.page({ game: 'midnight-zoomies' })
  await settle()
  assert.deepEqual(pendingIn(context.storage), [])
})

test('a refused run says so and is not kept', async () => {
  const { server, storage, scores } = await setup()
  await scores.setHandle('Ann')
  server.override = ({ line }) => (line === 'POST /v1/scores' ? { status: 422, body: { error: 'score_refused' } } : undefined)
  assert.deepEqual(await play(scores), { status: 'refused', reason: 'score_refused' })
  assert.deepEqual(pendingIn(storage), [])
})

test('a device clock that is wrong by a year does not drop saved runs', async () => {
  const context = await setup()
  await strand(context)
  const { server, storage, page } = context
  for (const years of [-1, 1]) {
    server.override = () => ({ status: 503, body: { error: 'unavailable' } })
    await page({ now: () => Date.now() + years * 365 * 86_400_000 })
    await settle()
    assert.equal(pendingIn(storage).length, 1)
  }
})

test('if the server no longer knows the player, the handle is asked for again and the run waits', async () => {
  const { server, storage, scores } = await setup()
  await scores.setHandle('Ann')
  server.people.clear()
  assert.deepEqual(await play(scores), { status: 'needs-handle' })
  assert.equal(scores.player, null)
  assert.equal(pendingIn(storage).length, 1)
  await scores.setHandle('Ann')
  await settle()
  assert.equal(scores.latest.status, 'posted')
})

test('newPlayer then setHandle claims the waiting run for the new player', async () => {
  const context = await setup()
  await strand(context) // Ann's run is saved but not posted
  const { server, storage, scores } = context
  const annKey = players(storage).list[0].key
  scores.newPlayer()
  assert.equal(scores.player, null)
  assert.equal(scores.latest.status, 'needs-handle')
  await scores.setHandle('Mia')
  await settle()
  const post = server.asked('POST /v1/scores').at(-1)
  assert.equal(scores.latest.status, 'posted')
  assert.notEqual(post.key, annKey)
  assert.deepEqual(scores.players.map(({ handle }) => handle), ['Ann', 'Mia'])
  assert.equal(server.people.get(annKey).handle, 'Ann')
})

test('newPlayer can be taken back: the first player and their waiting run return', async () => {
  const context = await setup()
  await strand(context) // Ann's run is saved but not posted
  const { server, storage, scores } = context
  const annKey = players(storage).list[0].key
  const undo = scores.newPlayer()
  assert.equal(scores.player, null)
  undo()
  await settle()
  assert.equal(scores.player.handle, 'Ann')
  assert.equal(scores.players.length, 1)
  assert.equal(server.asked('POST /v1/scores').at(-1).key, annKey)
  assert.equal(scores.latest.status, 'posted')
  assert.deepEqual(pendingIn(storage), [])
})

test('taking newPlayer back leaves an earlier result as it was', async () => {
  const { server, scores } = await setup()
  await scores.setHandle('Ann')
  await play(scores)
  const { latest } = scores
  scores.newPlayer()()
  await settle()
  assert.equal(scores.latest, latest)
  assert.equal(scores.player.handle, 'Ann')
  assert.equal(server.asked('POST /v1/scores').length, 1)
})

test('newPlayer can’t be taken back once the new player has a run or a name', async () => {
  const { scores } = await setup()
  await scores.setHandle('Ann')
  const afterRun = scores.newPlayer()
  await play(scores)
  afterRun()
  assert.equal(scores.player, null)
  assert.equal(scores.latest.status, 'needs-handle')
  await scores.setHandle('Mia')
  await settle()
  const afterName = scores.newPlayer()
  await scores.setHandle('Zoe')
  afterName()
  assert.equal(scores.player.handle, 'Zoe')
  scores.forgetMe()
  await settle()
  assert.equal(typeof scores.newPlayer(), 'function') // nobody to go back to
  scores.newPlayer()()
  assert.equal(scores.player, null)
})

test('newPlayer leaves runs already posted with the first player', async () => {
  const { server, scores } = await setup()
  await scores.setHandle('Ann')
  await play(scores)
  scores.newPlayer()
  await scores.setHandle('Mia')
  await settle()
  assert.equal(server.asked('POST /v1/scores').length, 1)
})

test('switching back to a known player posts the waiting run as them', async () => {
  const { server, storage, scores } = await setup()
  await scores.setHandle('Ann')
  const annKey = players(storage).list[0].key
  scores.newPlayer()
  await play(scores)
  assert.equal(scores.latest.status, 'needs-handle')
  scores.switchPlayer(0)
  await settle()
  assert.equal(scores.player.handle, 'Ann')
  assert.equal(scores.latest.status, 'posted')
  assert.equal(server.asked('POST /v1/scores')[0].key, annKey)
  assert.equal(scores.players.length, 1) // the unnamed player is not kept
})

test('a handle already used by another player on this browser is sent with fresh: true', async () => {
  const { server, scores } = await setup()
  await scores.setHandle('Tuna Queen')
  scores.newPlayer()
  await scores.setHandle(' tuna  queen')
  scores.newPlayer()
  await scores.setHandle('Mia')
  await scores.setHandle('mia') // their own handle, so not fresh
  assert.deepEqual(server.asked('PUT').map(({ body }) => body.fresh), [undefined, true, undefined, undefined])
})

test('a sixth player replaces the least recently used one that isn’t active', async () => {
  const { scores } = await setup()
  for (const handle of ['One', 'Two', 'Three', 'Four', 'Five']) {
    if (scores.player) scores.newPlayer()
    await scores.setHandle(handle)
  }
  scores.switchPlayer(0)
  scores.newPlayer()
  await scores.setHandle('Six')
  assert.deepEqual(scores.players.map(({ handle }) => handle), ['One', 'Three', 'Four', 'Five', 'Six'])
  assert.equal(scores.player.handle, 'Six')
})

test('players carry over to another game and another page', async () => {
  const { scores, page } = await setup()
  await scores.setHandle('Ann')
  assert.equal((await page({ game: 'midnight-zoomies' })).player.handle, 'Ann')
})

test('forgetMe removes the key and that player’s waiting runs, and keeps local bests', async () => {
  const context = await setup()
  await strand(context)
  const { server, storage, scores } = context
  const { key } = players(storage).list[0]
  assert.deepEqual(await scores.forgetMe(), { ok: true })
  assert.equal(server.asked('DELETE')[0].key, key)
  for (let i = 0; i < storage.length; i++) assert.ok(!storage.getItem(storage.key(i)).includes(key))
  assert.deepEqual(pendingIn(storage), [])
  assert.equal(scores.player, null)
  assert.equal(scores.best('points'), 500)
})

test('forgetMe says when it only unlinked a browser that had joined an existing player', async () => {
  const { server, scores } = await setup()
  server.override = ({ line }) =>
    line.startsWith('PUT') ? { status: 200, body: { id: 'a'.repeat(16), handle: 'Ann', tag: 'AAA', joined: true } } : undefined
  await scores.setHandle('Ann')
  assert.deepEqual(await scores.forgetMe(), { ok: true, detached: true })
})

test('forgetMe changes nothing when the server can’t be reached', async () => {
  const { server, scores } = await setup()
  await scores.setHandle('Ann')
  server.override = () => { throw new TypeError('Failed to fetch') }
  assert.deepEqual(await scores.forgetMe(), { ok: false, reason: 'offline' })
  assert.equal(scores.player.handle, 'Ann')
})

test('works for the page’s lifetime when storage throws', async () => {
  const { server, scores } = await setup({ storage: brokenStorage() })
  assert.equal((await play(scores)).status, 'needs-handle')
  await scores.setHandle('Ann')
  await settle()
  assert.equal(scores.latest.status, 'posted')
  assert.equal((await play(scores, { points: 900 })).status, 'posted')
  assert.equal(scores.best('points'), 900)
  assert.equal(new Set(server.asked('POST /v1/scores').map(({ key }) => key)).size, 1)
})

test('damaged saved data is ignored', async () => {
  const { storage, page } = await setup()
  storage.setItem('shwimp-scores:v1:players', '{"active":3,"list":[null,{"key":"x"}]}')
  storage.setItem('shwimp-scores:v1:pending:abc', 'nope')
  storage.setItem('shwimp-scores:v1:best:demo/points@1', '"lots"')
  const scores = await page()
  assert.equal(scores.player, null)
  assert.equal(scores.best('points'), null)
  await scores.setHandle('Ann')
  assert.equal((await play(scores)).status, 'posted')
})

test('at most 20 runs wait on the device', async () => {
  const { storage, scores } = await setup()
  for (let i = 0; i < 25; i++) await play(scores)
  assert.equal(pendingIn(storage).length, 20)
})

test('board gives rows, and the player’s own row once they have a handle', async () => {
  const { server, scores } = await setup()
  server.rows = [{ rank: 1, id: 'x', handle: 'Zed', tag: 'X', value: 900 }]
  assert.deepEqual(await scores.board('points', { period: 'week', limit: 5 }), { rows: server.rows, me: null, offline: false })
  assert.equal(server.requests.at(-1).line, 'GET /v1/boards/demo/points?period=week&limit=5')
  await scores.setHandle('Ann')
  assert.deepEqual((await scores.board('points')).me, { rank: 4, value: 70 })
})

test('info and format describe a board', async () => {
  const { scores } = await setup()
  assert.deepEqual(scores.info('count'), { name: 'Rounds', format: 'count', better: 'high', unit: 'cleared', labels: undefined })
  assert.equal(scores.format('time', 93_400), '1:33.4')
})

// A page that can be hidden and that notices input.
function fakeWindow(t) {
  const page = new EventTarget()
  const view = new EventTarget()
  page.hidden = false
  const before = { document: globalThis.document, add: globalThis.addEventListener, remove: globalThis.removeEventListener }
  globalThis.document = page
  globalThis.addEventListener = view.addEventListener.bind(view)
  globalThis.removeEventListener = view.removeEventListener.bind(view)
  t.after(() => {
    globalThis.document = before.document
    globalThis.addEventListener = before.add
    globalThis.removeEventListener = before.remove
  })
  return {
    show(visible) {
      page.hidden = !visible
      page.dispatchEvent(new Event('visibilitychange'))
    },
    touch: () => view.dispatchEvent(new Event('pointerdown'))
  }
}

async function watching(t) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const view = fakeWindow(t)
  const context = await setup()
  const drawn = []
  const stop = context.scores.watch('points', { period: 'today' }, (board) => drawn.push(board))
  await settle()
  const pass = async (ms, step = 1_000) => {
    for (let waited = 0; waited < ms; waited += step) {
      t.mock.timers.tick(step)
      await settle()
    }
  }
  const polls = () => context.server.asked('GET /v1/boards/demo/points?').length
  return { ...context, ...view, drawn, stop, pass, polls }
}

test('watch polls every 30 s while visible, and stops when asked', async (t) => {
  const { drawn, stop, pass, polls } = await watching(t)
  assert.equal(polls(), 1)
  assert.deepEqual(drawn, [{ rows: [], me: null, offline: false }])
  await pass(29_000)
  assert.equal(polls(), 1)
  await pass(1_000)
  assert.equal(polls(), 2)
  stop()
  await pass(120_000, 10_000)
  assert.equal(polls(), 2)
  assert.equal(drawn.length, 2)
})

test('watch does not poll while hidden, and catches up when shown', async (t) => {
  const { show, pass, polls } = await watching(t)
  show(false)
  await pass(120_000, 10_000)
  assert.equal(polls(), 1)
  show(true)
  await settle()
  assert.equal(polls(), 2)
  show(false)
  show(true) // flicking between tabs doesn't ask again
  await settle()
  assert.equal(polls(), 2)
  await pass(30_000)
  assert.equal(polls(), 3)
})

test('watch waits longer after errors, up to 5 minutes, and recovers', async (t) => {
  const { server, touch, drawn, pass, polls } = await watching(t)
  server.override = () => ({ status: 503, body: { error: 'unavailable' } })
  await pass(30_000)
  assert.equal(polls(), 2)
  assert.equal(drawn.at(-1).offline, true)
  const gaps = []
  for (let i = 0; i < 5; i++) {
    const before = polls()
    let waited = 0
    while (polls() === before) {
      touch()
      await pass(10_000, 10_000)
      waited += 10
    }
    gaps.push(waited)
  }
  assert.deepEqual(gaps, [60, 120, 240, 300, 300])
  server.override = null
  touch()
  await pass(300_000, 10_000)
  assert.equal(drawn.at(-1).offline, false)
  const before = polls()
  touch()
  await pass(30_000)
  assert.equal(polls(), before + 1)
})

test('watch stops after 10 minutes without input and resumes on input', async (t) => {
  const { touch, pass, polls } = await watching(t)
  await pass(600_000, 10_000)
  const before = polls()
  assert.ok(before >= 20)
  await pass(600_000, 10_000)
  assert.equal(polls(), before)
  touch()
  await settle()
  assert.equal(polls(), before + 1)
  await pass(30_000)
  assert.equal(polls(), before + 2)
})

test('two watchers on one board share one request', async (t) => {
  const { scores, drawn, stop, pass, polls } = await watching(t)
  const second = []
  const stopSecond = scores.watch('points', { period: 'today' }, (board) => second.push(board))
  await settle()
  assert.equal(polls(), 1)
  assert.deepEqual(second, drawn)
  await pass(30_000)
  assert.equal(polls(), 2)
  assert.equal(second.length, 2)
  stop()
  await pass(30_000)
  assert.deepEqual([polls(), drawn.length, second.length], [3, 2, 3])
  stopSecond()
})

test('watching a board again shows the last answer at once, and asks only when it is 30 s old', async (t) => {
  const { scores, stop, pass, polls } = await watching(t)
  stop()
  await pass(10_000)
  const again = []
  const stopAgain = scores.watch('points', { period: 'today' }, (board) => again.push(board))
  await settle()
  assert.deepEqual([again.length, polls()], [1, 1])
  await pass(20_000)
  assert.deepEqual([again.length, polls()], [2, 2])
  stopAgain()
  await pass(40_000)
  scores.watch('points', { period: 'today' }, (board) => again.push(board))
  await settle()
  assert.equal(polls(), 3)
})

test('a new score or a change of player drops the answers kept from before', async (t) => {
  const { scores, stop, polls } = await watching(t)
  stop()
  await scores.setHandle('Ann')
  scores.watch('points', { period: 'today' }, () => {})()
  assert.equal(polls(), 2)
  await settle()
  await play(scores)
  const seen = []
  scores.watch('points', { period: 'today' }, (board) => seen.push(board))
  await settle()
  assert.equal(polls(), 3)
  assert.equal(seen.length, 1)
})

test('an answer that never came is not kept', async (t) => {
  const { server, scores, stop } = await watching(t)
  stop()
  const seen = []
  const look = async () => {
    const stopLooking = scores.watch('time', {}, (board) => seen.push(board.offline))
    await settle()
    stopLooking()
  }
  server.override = () => { throw new TypeError('Failed to fetch') }
  await look()
  server.override = null
  await look()
  assert.deepEqual(seen, [true, false])
})

test('watch reads the player’s own row when it opens and after they post, not on every poll', async (t) => {
  const { server, scores, drawn, pass, polls } = await watching(t)
  const own = () => server.asked('GET /v1/boards/demo/points/me').length
  assert.equal(own(), 0)
  await scores.setHandle('Ann')
  await settle()
  assert.equal(own(), 1)
  assert.deepEqual(drawn.at(-1).me, { rank: 4, value: 70 })
  await pass(90_000, 10_000)
  assert.equal(own(), 1)
  assert.deepEqual(drawn.at(-1).me, { rank: 4, value: 70 })
  const before = polls()
  await play(scores)
  await settle()
  assert.deepEqual([own(), polls()], [2, before + 1])
})

test('a score posted while the board is still loading is not missed', async (t) => {
  const { server, scores, drawn } = await watching(t)
  let answer
  server.override = ({ line }) => (line.includes('/me?') ? new Promise((resolve) => { answer = resolve }) : undefined)
  await scores.setHandle('Ann')
  await settle() // the board is now waiting for Ann's row, which is still empty
  const early = answer
  server.override = null
  await play(scores)
  early({ status: 200, body: { rank: null } })
  await settle()
  assert.deepEqual(drawn.at(-1).me, { rank: 4, value: 70 })
})

test('a mistake in one callback does not stop the others', async (t) => {
  const { scores } = await watching(t)
  const errors = t.mock.method(console, 'error', () => {})
  const seen = []
  scores.watch('time', {}, () => { throw new Error('oops') })
  scores.watch('time', {}, (board) => seen.push(board))
  await settle()
  assert.equal(seen.length, 1)
  assert.equal(errors.mock.callCount(), 1)
})
