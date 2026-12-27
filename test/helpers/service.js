import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { Miniflare } from 'miniflare'
import { migrate, workerOptions } from './d1.js'

// The limits that "npm run dev" uses. ops.test.js checks that the live ones are the same.
export const LIMITS = JSON.parse(
  readFileSync(new URL('../../service/wrangler.jsonc', import.meta.url), 'utf8').replace(/^\s*\/\/.*$/gm, '')
).ratelimits

// The local rate limiter starts afresh on every clock minute, so a test that counts needs to fit in one.
export async function withinOneMinute(seconds) {
  const left = 60_000 - (Date.now() % 60_000)
  if (left < seconds * 1000) await new Promise((resolve) => setTimeout(resolve, left + 50))
}

let bundle

async function script() {
  bundle ??= build({
    entryPoints: [fileURLToPath(new URL('./worker-entry.js', import.meta.url))],
    bundle: true, format: 'esm', target: 'es2022', write: false
  })
  return (await bundle).outputFiles[0].text
}

// Runs the service in workerd with its own empty database.
// now: a fixed start time. Without it the real clock is used. advance() moves either one.
export async function startService({ now, dev = true, migrated = true, limits = true, secret = 'test-secret' } = {}) {
  const logs = []
  const limiters = LIMITS.map(({ name, namespace_id: namespace, simple }) => [
    name, { type: 'rate-limit', namespace, simple: limits ? simple : { ...simple, limit: 1_000_000 } }
  ])
  const text = (value) => ({ type: 'text', value })
  const miniflare = new Miniflare({
    ...workerOptions({
      script: await script(),
      env: {
        DB: { type: 'd1', id: 'test' },
        ...Object.fromEntries(limiters),
        ...(secret && { SIGNING_SECRET: text(secret) }),
        ...(dev && { DEV: text('1') })
      },
      dev: { stripCfConnectingIp: false }
    }),
    host: '127.0.0.1',
    port: 0,
    handleStructuredLogs: (log) => logs.push(log)
  })
  const url = (await miniflare.ready).origin
  const db = await miniflare.getD1Database('DB')
  if (migrated) await migrate(db)
  const clock = async (query) => (await fetch(`${url}/__clock?${query}`)).text()
  if (now !== undefined) await clock(`fixed=${now}`)
  return {
    url,
    db,
    logs,
    advance: (ms) => clock(`advance=${ms}`),
    scheduled: async () => (await miniflare.getWorker()).scheduled({ cron: '17 4 * * *' }),
    close: () => miniflare.dispose()
  }
}
