import { after } from 'node:test'
import { readFileSync, readdirSync } from 'node:fs'
import { Miniflare } from 'miniflare'

const folder = new URL('../../service/migrations/', import.meta.url)
const open = []

after(() => Promise.all(open.map((miniflare) => miniflare.dispose())))

export async function migrate(db) {
  for (const file of readdirSync(folder).sort()) {
    const sql = readFileSync(new URL(file, folder), 'utf8').replace(/--.*$/gm, '')
    const statements = sql.split(';').map((statement) => statement.trim()).filter(Boolean)
    await db.batch(statements.map((statement) => db.prepare(statement)))
  }
  return db
}

// One worker, in Miniflare 5's options format.
export const workerOptions = ({ script, env, dev = {} }) => ({
  telemetry: { enabled: false },
  logRequests: false,
  workers: [
    {
      config: {
        name: 'shwimp-scores',
        compatibilityDate: '2026-12-01',
        manifest: { mainModule: 'worker.mjs', modules: { 'worker.mjs': { type: 'esm', contents: script } } },
        env
      },
      dev
    }
  ]
})

// An empty database with every migration applied. It closes when the test file ends.
export async function freshDb() {
  const miniflare = new Miniflare(workerOptions({ script: 'export default {}', env: { DB: { type: 'd1', id: 'test' } } }))
  open.push(miniflare)
  return migrate(await miniflare.getD1Database('DB'))
}
