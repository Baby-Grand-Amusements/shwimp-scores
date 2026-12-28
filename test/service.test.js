import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { parseEnv } from 'node:util'
import { LIMITS as NEEDED } from '@scorecade/service'
import { games } from '../boards/index.js'
import demo from '../demo/scores.config.js'
import live from '../scores.config.js'
import { LIMITS, startService } from './helpers/service.js'

const HOME = 'https://dills122.github.io'

async function start(t, options) {
  const service = await startService(options)
  t.after(service.close)
  const call = async (method, path, { body, player, origin = HOME } = {}) => {
    const response = await fetch(service.url + path, {
      method, body: body && JSON.stringify(body),
      headers: { ...(origin && { origin }), 'cf-connecting-ip': '203.0.113.5', ...(player && { authorization: `Player ${player.repeat(32)}` }) }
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
  assert.equal((await call('PUT', '/v1/player', { player: 'a', body: { handle: 'Ann' } })).status, 200)
  const { ticket } = (await call('POST', '/v1/runs', { body: { game: 'midnight-zoomies' } })).body
  const post = () => call('POST', '/v1/scores', { player: 'a', body: { ticket, scores: { classic: 12_300 } } })
  assert.equal((await post()).status, 422, 'too soon')
  await advance(61_000)
  assert.deepEqual((await post()).body, { boards: { classic: { today: 1, week: 1, all: 1, newBest: true } } })
  const { rows } = (await call('GET', '/v1/boards/midnight-zoomies/classic')).body
  assert.deepEqual(rows.map(({ rank, handle, value }) => [rank, handle, value]), [[1, 'Ann', 12_300]])
})

test('only the games’ own sites and copies opened from disk are let in', async (t) => {
  const { call } = await start(t, { dev: false })
  const statuses = async (...origins) => Promise.all(origins.map(async (origin) => (await call('GET', '/v1/boards/pulse-drive/score', { origin })).status))
  assert.deepEqual(await statuses(HOME, 'https://shwimp.dev', 'null'), [200, 200, 200])
  assert.deepEqual(await statuses('https://evil.test', 'https://sub.shwimp.dev', 'http://shwimp.dev', 'http://localhost:8788'), [403, 403, 403, 403])
})

test('nobody can take the owner’s names', async (t) => {
  const { call } = await start(t, { dev: false })
  for (const handle of ['dills122', 'Dills_122', 'shwimpdev', 'The Shwimp Dev', 'ShwimpOfficial', 'admin'])
    assert.equal((await call('PUT', '/v1/player', { player: 'b', body: { handle } })).status, 422, handle)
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
