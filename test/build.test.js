import { test } from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import { gzipSync } from 'node:zlib'
import { buildLibrary, buildWorker } from '../scripts/build.mjs'
import { fakeStorage } from './helpers/page.js'

const plain = await buildLibrary({ format: 'iife' })

const load = (script) => {
  const context = vm.createContext({ URL, EventTarget, Event, Headers, AbortController, setTimeout, clearTimeout, console: { warn() {} } })
  vm.runInContext(script, context)
  return context.ShwimpScores
}

test('the plain script defines ShwimpScores', () => {
  const scores = load(plain).create({ game: 'midnight-zoomies' })
  assert.equal(scores.info('cart-attack').name, 'Cart Attack')
})

test('the plain script has nothing a game’s build would mistake for a marker', () => {
  assert.doesNotMatch(plain, /<\/script/i)
  assert.doesNotMatch(plain, /@@\w+@@/)
  assert.doesNotMatch(plain, /__\w+__/)
})

test('the plain script is at most 12 KB gzipped', () => {
  const size = gzipSync(plain).length
  assert.ok(size <= 12_288, `${size} bytes`)
})

test('both library builds start with the version and license', async () => {
  for (const script of [plain, await buildLibrary({ format: 'esm' })])
    assert.match(script.slice(0, 200), /^\/\*! shwimp-scores \d+\.\d+\.\d+.*MIT/)
})

test('the module build exports create', async () => {
  const script = await buildLibrary({ format: 'esm' })
  const module = await import(`data:text/javascript;base64,${Buffer.from(script).toString('base64')}`)
  assert.equal(module.create({ game: 'shwimps-snow-taxi', storage: fakeStorage() }).info('time').better, 'low')
})

test('release builds leave out the demo boards and server-side limits; the dev build has the demo', async () => {
  assert.equal(load(plain).create({ game: 'demo' }).info('points'), null)
  assert.doesNotMatch(plain, /minSeconds|maxPerSecond/)
  const dev = await buildLibrary({ format: 'iife', dev: true })
  assert.equal(load(dev).create({ game: 'demo' }).info('points').name, 'Points')
})

test('the worker bundle is one module with a default export', async () => {
  const script = await buildWorker()
  const module = await import(`data:text/javascript;base64,${Buffer.from(script).toString('base64')}`)
  assert.deepEqual(Object.keys(module.default).sort(), ['fetch', 'scheduled'])
})
