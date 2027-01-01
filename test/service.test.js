import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { parseEnv } from 'node:util'
import { LIMITS as NEEDED } from '@scorecade/service'
import { games } from '../boards/index.js'
import demo from '../demo/scores.config.js'
import live from '../scores.config.js'
import { LIMITS, startService } from './helpers/service.js'

const HOME = 'https://baby-grand-amusements.github.io'
const ANN = 'a'.repeat(32)

async function start(t, options) {
  const service = await startService(options)
  t.after(service.close)
  const call = async (method, path, { body, player, origin = HOME, address = '203.0.113.5' } = {}) => {
    const response = await fetch(service.url + path, {
      method, body: body && JSON.stringify(body),
      headers: { ...(origin && { origin }), 'cf-connecting-ip': address, ...(player && { authorization: `Player ${player}` }) }
    })
    const text = await response.text()
    return { status: response.status, body: text ? JSON.parse(text) : null }
  }
  return { ...service, call }
}

test('the service has every game with all of its boards and limits', () => {
  const { demo: _, ...real } = games
  assert.deepEqual(Object.keys(live.games), Object.keys(real))
  for (const [game, boards] of Object.entries(real)) {
    assert.deepEqual(Object.keys(live.games[game].boards), boards.map(({ id }) => id), game)
    for (const { game: _, id, max, minSeconds, maxPerSecond, ...board } of boards) {
      assert.deepEqual(live.games[game].boards[id], board, `${game}/${id}`)
      assert.deepEqual(live.games[game].limits[id], { max, minSeconds, ...(maxPerSecond && { maxPerSecond }) }, `${game}/${id}`)
    }
  }
})

test('the demo boards are only on this computer', async (t) => {
  assert.deepEqual(Object.keys(demo.games), [...Object.keys(live.games), 'demo'])
  const [online, here] = await Promise.all([start(t, { dev: false }), start(t)])
  const board = ['GET', '/v1/boards/demo/points']
  assert.deepEqual([(await online.call(...board)).status, (await here.call(...board)).status], [404, 200])
})

test('a run in a live game reaches its board', async (t) => {
  const { call, advance } = await start(t, { dev: false })
  assert.equal((await call('PUT', '/v1/player', { player: ANN, body: { handle: 'Ann' } })).status, 200)
  const { ticket } = (await call('POST', '/v1/runs', { body: { game: 'midnight-zoomies' } })).body
  const post = () => call('POST', '/v1/scores', { player: ANN, body: { ticket, scores: { classic: 12_300 } } })
  assert.equal((await post()).status, 422, 'too soon')
  await advance(61_000)
  assert.deepEqual((await post()).body, { boards: { classic: { today: 1, week: 1, all: 1, newBest: true } } })
  const { rows } = (await call('GET', '/v1/boards/midnight-zoomies/classic')).body
  assert.deepEqual(rows.map(({ rank, handle, value }) => [rank, handle, value]), [[1, 'Ann', 12_300]])
})

// Refusing a real score is worse than accepting a fake one, so these are the most and least that each game
// was seen to give, by bots that play better or worse than anyone.
test('every score a game can really give is saved', async (t) => {
  const { call, advance } = await start(t, { dev: false })
  let players = 0
  async function post(game, scores, seconds) {
    const player = (++players).toString(16).padStart(2, '0')
    const visitor = { player: player.repeat(16), address: `198.51.100.${players}` }
    assert.equal((await call('PUT', '/v1/player', { ...visitor, body: { handle: `Player ${players}` } })).status, 200)
    const { ticket } = (await call('POST', '/v1/runs', { ...visitor, body: { game } })).body
    await advance(seconds * 1000)
    return (await call('POST', '/v1/scores', { ...visitor, body: { ticket, scores } })).status
  }
  const saved = async (...run) => assert.equal(await post(...run), 200, JSON.stringify(run))
  const refused = async (...run) => assert.equal(await post(...run), 422, JSON.stringify(run))

  // The fastest ride, and one of just under a day, when its ticket ends.
  await saved('shwimps-snow-taxi', { time: 6_350, coins: 2_196 }, 6.35)
  await saved('shwimps-snow-taxi', { time: 86_000_000, coins: 300 }, 86_000)

  // Every treat on a royal or double tray, all the yarn, every jam jumped and the full speed bonus.
  await saved('shwimps-midnight-bakery', { cozy: 2_825 }, 6)
  await saved('shwimps-midnight-bakery', { rush: 3_550 }, 8)
  await saved('shwimps-midnight-bakery', { cozy: 780 }, 7_200)
  await refused('shwimps-midnight-bakery', { cozy: 60_000 }, 60)

  // The longer a run, the faster it scores. From 1 minute to 5 hours, with half as much again to spare.
  for (const [minutes, score] of [[1, 261_780], [10, 5_625_680], [40, 42_434_780], [150, 648_464_400], [300, 2_203_966_844]])
    await saved('pulse-drive', { score: score * 1.5 }, minutes * 60)
  await saved('pulse-drive', { score: 65 }, 7) // one kill, then hit three times
  await refused('pulse-drive', { score: 100_000_000 }, 60)

  // Nothing broken in no time, and everything broken with every window.
  const invoices = { bungalow: [820, -845], loft: [1_280, -700], estate: [1_615, -480], arcade: [1_445, -565], observatory: [1_900, -420] }
  for (const [job, totals] of Object.entries(invoices))
    for (const total of totals) await saved('shwimps-moving-company', { [job]: total }, 9)
  await refused('shwimps-moving-company', { loft: 10_000 }, 60)

  // The ferry leaves after 90 seconds. At full tilt from kerb to ferry it would take 38, and nothing goes that fast.
  await saved('dills122-six-feet-downhill', { 'daisy-hill': 38_060 }, 38.06)
  await saved('dills122-six-feet-downhill', { 'first-light': 90_000 }, 93)
  await refused('dills122-six-feet-downhill', { 'daisy-hill': 30_000 }, 60)
  await refused('dills122-six-feet-downhill', { 'daisy-hill': 91_000 }, 120)

  // A whale may take all day over a hunt, but not less time than the hunt has gone on.
  await saved('dills122-thar-she-blows-back', { 'first-blood': 4_000 }, 5)
  await saved('dills122-thar-she-blows-back', { 'the-last-whaler-black-tide': 80_000_000 }, 80_001)
  await refused('dills122-thar-she-blows-back', { 'first-blood': 90_000 }, 30)

  // A season can go on another day, so its last market may be all there is to see of it. Every order in every
  // market with a bee and an exhibit would make 863, which no hand of flowers can do.
  await saved('dills122-snip-shop', { season: 0 }, 1)
  await saved('dills122-snip-shop', { season: 863 }, 1)
  await refused('dills122-snip-shop', { season: 5_000 }, 600)

  // The game runs 1/64 faster for every error blocked, and an error is at least 4 steps behind the last one.
  await saved('dills122-core-dump', { blocked: 1 }, 2)
  await saved('dills122-core-dump', { blocked: 255 }, 41)
  await refused('dills122-core-dump', { blocked: 256 }, 600)
  await refused('dills122-core-dump', { blocked: 200 }, 5)
})

test('only the games’ own sites and copies opened from disk are let in', async (t) => {
  const { call } = await start(t, { dev: false })
  const statuses = async (...origins) => Promise.all(origins.map(async (origin) => (await call('GET', '/v1/boards/pulse-drive/score', { origin })).status))
  assert.deepEqual(await statuses(HOME, 'https://dills122.github.io', 'https://shwimp.dev', 'null'), [200, 200, 200, 200])
  assert.deepEqual(await statuses('https://evil.test', 'https://sub.shwimp.dev', 'http://shwimp.dev', 'http://localhost:8788'), [403, 403, 403, 403])
})

test('nobody can take the owner’s names', async (t) => {
  const { call } = await start(t, { dev: false })
  for (const handle of ['dills122', 'Dills_122', 'shwimpdev', 'The Shwimp Dev', 'ShwimpOfficial', 'admin'])
    assert.equal((await call('PUT', '/v1/player', { player: 'b'.repeat(32), body: { handle } })).status, 422, handle)
})

test('OpenTofu gives the service the limits it is made for', () => {
  assert.deepEqual(LIMITS.map(({ simple: { limit, period } }) => ({ limit, seconds: period })), Object.values(NEEDED))
  assert.equal(new Set(LIMITS.map(({ namespace }) => namespace)).size, 4)
})

test('the example settings name what OpenTofu made', () => {
  const read = (name) => readFileSync(new URL(`../${name}`, import.meta.url), 'utf8')
  const [settings, infra] = [parseEnv(read('.env.example')), read('infra/main.tf')]
  assert.deepEqual([...infra.matchAll(/^\s+(?:script_)?name\s+= "([a-z-]+)"/gm)].map(([, name]) => name), Array(2).fill(settings.SCORES_NAME))
  assert.equal(/hostname\s+= "(.*)"/.exec(infra)[1], settings.SCORES_DOMAIN)
  assert.deepEqual([settings.CLOUDFLARE_API_TOKEN, settings.CLOUDFLARE_ACCOUNT_ID, settings.CLOUDFLARE_ZONE_ID], ['', '', ''])
})
