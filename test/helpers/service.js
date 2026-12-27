import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { Miniflare } from 'miniflare'
import { migrate, workerOptions } from './d1.js'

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
  const limiter = (limit, namespace) => ({ type: 'rate-limit', namespace, simple: { limit: limits ? limit : 1_000_000, period: 60 } })
  const text = (value) => ({ type: 'text', value })
  const miniflare = new Miniflare({
    ...workerOptions({
      script: await script(),
      env: {
        DB: { type: 'd1', id: 'test' },
        PLAYER_LIMIT: limiter(12, '1'),
        CONN_LIMIT: limiter(60, '2'),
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
