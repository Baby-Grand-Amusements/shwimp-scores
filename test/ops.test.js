import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { cloudEnv, readSettings } from '../scripts/cloud.mjs'
import { operate, smoke } from '../scripts/ops.mjs'
import { LIMITS, startService } from './helpers/service.js'

const account = 'a'.repeat(32)
const zone = 'b'.repeat(32)
const env = (changes = {}) =>
  Object.entries({ CLOUDFLARE_API_TOKEN: 'token', CLOUDFLARE_ACCOUNT_ID: account, CLOUDFLARE_ZONE_ID: zone, ...changes })
    .map(([name, value]) => `${name}=${value}`)
    .join('\n')

test('settings are read from .env and reach OpenTofu as variables', () => {
  const settings = readSettings(env())
  assert.deepEqual(settings, { token: 'token', accountId: account, zoneId: zone })
  const child = cloudEnv(settings)
  assert.equal(child.TF_VAR_account_id, account)
  assert.equal(child.TF_VAR_zone_id, zone)
  assert.equal(child.CLOUDFLARE_API_TOKEN, 'token')
})

test('ids that are not 32 hex characters are refused by name', () => {
  for (const name of ['CLOUDFLARE_ACCOUNT_ID', 'CLOUDFLARE_ZONE_ID'])
    for (const value of ['', 'a'.repeat(31), 'a'.repeat(33), 'g'.repeat(32), 'shwimp.dev'])
      assert.throws(() => readSettings(env({ [name]: value })), new RegExp(name), `${name}=${value}`)
  assert.throws(() => readSettings(env({ CLOUDFLARE_API_TOKEN: '' })), /CLOUDFLARE_API_TOKEN/)
})

// Records the commands instead of running them. fails: text of the command that should fail.
function recorder({ database = true, fails, source = { merged: true, clean: true } } = {}) {
  const ran = []
  let exists = database
  return {
    ran,
    tools: {
      run(command, args) {
        const line = [command, ...args].join(' ')
        ran.push(line)
        if (fails && line.includes(fails)) throw new Error(`${line} failed`)
        if (line.includes('-target=cloudflare_d1_database.scores')) exists = true
      },
      migrate() {
        assert.ok(exists, 'migrations need the database first')
        ran.push('migrate')
      },
      hasDatabase: () => exists,
      source: () => source,
      smoke: async () => { ran.push('smoke') }
    }
  }
}

test('deploy tests, builds, migrates, applies and then checks the live service', async () => {
  const { ran, tools } = recorder()
  await operate('deploy', tools)
  assert.deepEqual(ran, ['npm test', 'npm run build', 'tofu -chdir=infra init', 'migrate', 'tofu -chdir=infra apply', 'smoke'])
})

test('the first deploy creates only the database before migrating', async () => {
  const { ran, tools } = recorder({ database: false })
  await operate('deploy', tools)
  assert.deepEqual(ran, [
    'npm test', 'npm run build', 'tofu -chdir=infra init',
    'tofu -chdir=infra apply -target=cloudflare_d1_database.scores',
    'migrate', 'tofu -chdir=infra apply', 'smoke'
  ])
})

test('deploy stops at the first failure', async () => {
  for (const [fails, last] of [['npm test', 1], ['run build', 2], ['infra init', 3], ['infra apply', 5]]) {
    const { ran, tools } = recorder({ fails })
    await assert.rejects(operate('deploy', tools))
    assert.equal(ran.length, last, fails)
  }
})

test('only committed code from main goes live, because its tests and build run beside the secrets', async () => {
  for (const source of [{ merged: false, clean: true }, { merged: true, clean: false }])
    for (const action of ['deploy', 'apply', 'migrate']) {
      const { ran, tools } = recorder({ source })
      await assert.rejects(operate(action, tools), /main/)
      assert.deepEqual(ran, [])
    }
  const { ran, tools } = recorder({ source: { merged: false, clean: false } })
  await operate('plan', tools) // only looks
  assert.ok(ran.length > 0)
})

test('OpenTofu’s own approval prompt is never switched off', async () => {
  for (const action of ['plan', 'apply', 'deploy', 'migrate']) {
    const { ran, tools } = recorder({ database: action === 'migrate' })
    await operate(action, tools)
    assert.ok(ran.length > 0)
    assert.ok(!ran.some((line) => /auto-approve/.test(line)), action)
  }
})

test('plan and apply build first, because OpenTofu uploads the built Worker', async () => {
  for (const action of ['plan', 'apply']) {
    const { ran, tools } = recorder()
    await operate(action, tools)
    assert.deepEqual(ran, ['npm run build', 'tofu -chdir=infra init', `tofu -chdir=infra ${action}`])
  }
})

test('an unknown action prints usage and exits 1', () => {
  const script = fileURLToPath(new URL('../scripts/ops.mjs', import.meta.url))
  for (const argv of [[], ['destroy'], ['constructor']]) {
    const { status, stderr } = spawnSync(process.execPath, [script, ...argv], { encoding: 'utf8' })
    assert.equal(status, 1)
    assert.match(stderr, /Usage/)
  }
})

test('the live limits are the ones used in development and tests', () => {
  const text = readFileSync(new URL('../infra/main.tf', import.meta.url), 'utf8')
  const live = [...text.matchAll(/name\s+= "(\w+)"\s+type\s+= "ratelimit"\s+namespace_id = "(\d+)"\s+simple\s+= \{ limit = (\d+), period = (\d+) \}/g)]
  assert.deepEqual(
    live.map(([, name, namespace_id, limit, period]) => ({ name, namespace_id, simple: { limit: Number(limit), period: Number(period) } })),
    LIMITS
  )
  assert.equal(new Set(LIMITS.map(({ namespace_id }) => namespace_id)).size, LIMITS.length)
  // Every limit the service asks for exists.
  const asked = readFileSync(new URL('../service/src/app.js', import.meta.url), 'utf8').matchAll(/\w+_LIMIT/g)
  assert.deepEqual([...new Set([...asked].map(([name]) => name))].sort(), LIMITS.map(({ name }) => name).sort())
})

const passed = (results) => Object.fromEntries(results.map(({ name, ok }) => [name, ok]))

test('smoke passes against a healthy service', async (t) => {
  const service = await startService({ dev: false })
  t.after(() => service.close())
  const results = await smoke({ url: service.url, workersDev: null, patience: 0 })
  assert.deepEqual(passed(results), { 'a board loads': true, 'other websites are refused': true, 'workers.dev is off': true, 'the rate limiter works': true })
})

test('smoke notices a missing rate limiter and gives the fallback', async (t) => {
  const service = await startService({ dev: false, limits: false })
  t.after(() => service.close())
  const results = await smoke({ url: service.url, workersDev: null, patience: 0 })
  const limiter = results.find(({ name }) => name === 'the rate limiter works')
  assert.equal(limiter.ok, false)
  assert.match(limiter.detail, /recent runs in D1/)
})

test('smoke notices when workers.dev still answers, or nothing does', async (t) => {
  const service = await startService({ dev: false })
  t.after(() => service.close())
  const open = await smoke({ url: service.url, workersDev: service.url, patience: 0 })
  assert.equal(passed(open)['workers.dev is off'], false)
  const nothing = await smoke({ url: 'http://127.0.0.1:9', workersDev: 'http://127.0.0.1:9', patience: 0 })
  assert.deepEqual(passed(nothing), { 'a board loads': false, 'other websites are refused': false, 'workers.dev is off': true, 'the rate limiter works': false })
})

test('smoke says when this computer can’t find the address, instead of failing checks it never made', async () => {
  // Names ending in .invalid never exist.
  const results = await smoke({ url: 'https://scores.invalid', workersDev: null, patience: 0 })
  assert.deepEqual(passed(results), { 'this computer can find the address': false })
  assert.match(results[0].detail, /scores\.invalid.*30 minutes.*npm run smoke/)
})

test('smoke doesn’t blame the address once the service has answered', async (t) => {
  const real = globalThis.fetch
  t.after(() => { globalThis.fetch = real })
  let calls = 0
  globalThis.fetch = async () => {
    if (++calls === 1) throw new TypeError('fetch failed', { cause: { code: 'ENOTFOUND' } })
    return new Response('{}', { status: 500 })
  }
  const results = await smoke({ url: 'https://scores.invalid', workersDev: null, patience: 1_000 }) // time for one more try
  assert.equal(passed(results)['a board loads'], false)
})
