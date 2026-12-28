import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { MIGRATIONS } from '@scorecade/service/sqlite'
import { build } from 'esbuild'
import { Miniflare } from 'miniflare'

const root = fileURLToPath(new URL('../..', import.meta.url))
const infra = readFileSync(new URL('../../infra/main.tf', import.meta.url), 'utf8')

// Requests a minute, as OpenTofu gives them to the live Worker.
export const LIMITS = [...infra.matchAll(/name\s+= "(\w+)"\s+type\s+= "ratelimit"\s+namespace_id = "(\d+)"\s+simple\s+= \{ limit = (\d+), period = (\d+) \}/g)]
  .map(([, name, namespace, limit, period]) => ({ name, namespace, simple: { limit: Number(limit), period: Number(period) } }))

// The service with a clock that tests can move. It reads the time through Date.now.
const CLOCK = `
let offset = 0
const now = Date.now
Date.now = () => now() + offset
export const advance = (ms) => { offset += ms }`
const entry = (worker) => `
import { advance } from 'clock'
import worker from './${worker}'
export default {
  ...worker,
  fetch(request, env, context) {
    const url = new URL(request.url)
    if (url.pathname !== '/__advance') return worker.fetch(request, env, context)
    advance(Number(url.searchParams.get('ms')))
    return new Response('ok')
  }
}`

const bundles = new Map()
async function script(worker) {
  if (!bundles.has(worker)) bundles.set(worker, build({
    stdin: { contents: entry(worker), resolveDir: root }, bundle: true, format: 'esm', target: 'es2022', write: false,
    conditions: ['workerd', 'worker', 'browser'],
    plugins: [{
      name: 'clock',
      setup(context) {
        context.onResolve({ filter: /^clock$/ }, () => ({ path: 'clock', namespace: 'clock' }))
        context.onLoad({ filter: /.*/, namespace: 'clock' }, () => ({ contents: CLOCK }))
      }
    }]
  }))
  return (await bundles.get(worker)).outputFiles[0].text
}

// Runs the service in Cloudflare's own runtime with its own empty database.
// dev: with the demo boards, for pages on this computer, as "npm run dev" does. Otherwise as it is live.
export async function startService({ dev = true } = {}) {
  const text = (value) => ({ type: 'text', value })
  const miniflare = new Miniflare({
    telemetry: { enabled: false },
    logRequests: false,
    host: '127.0.0.1',
    port: 0,
    workers: [{
      config: {
        name: 'shwimp-scores',
        compatibilityDate: /compatibility_date = "(.*)"/.exec(infra)[1],
        manifest: { mainModule: 'worker.mjs', modules: { 'worker.mjs': { type: 'esm', contents: await script(dev ? 'demo/worker.js' : 'worker.js') } } },
        env: {
          DB: { type: 'd1', id: 'test' },
          SIGNING_SECRET: text('a secret for tests, and for nothing else'),
          ...(dev && { DEV: text('1') }),
          ...Object.fromEntries(LIMITS.map(({ name, namespace, simple }) => [name, { type: 'rate-limit', namespace, simple }]))
        }
      },
      dev: { stripCfConnectingIp: false }
    }]
  })
  const url = (await miniflare.ready).origin
  const db = await miniflare.getD1Database('DB')
  const statements = MIGRATIONS.join('\n').replace(/--.*$/gm, '').split(';').map((sql) => sql.trim()).filter(Boolean)
  await db.batch(statements.map((sql) => db.prepare(sql)))
  return {
    url,
    db,
    advance: async (ms) => (await fetch(`${url}/__advance?ms=${ms}`)).text(),
    close: () => miniflare.dispose()
  }
}
