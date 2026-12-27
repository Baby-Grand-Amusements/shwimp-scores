// Runs the service (port 8787) and the demo page (port 8788) on this computer, with the demo boards.
// Data stays in service/.wrangler.
import { spawn, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { serveDemo } from './demo-server.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))
const wrangler = fileURLToPath(new URL('../node_modules/wrangler/bin/wrangler.js', import.meta.url))
const config = ['--config', 'service/wrangler.jsonc']
// CI=1 answers Wrangler's "apply these migrations?" for the local database.
const options = { cwd: root, stdio: 'inherit', env: { ...process.env, CI: '1' } }

const migrated = spawnSync(process.execPath, [wrangler, 'd1', 'migrations', 'apply', 'DB', '--local', ...config], options)
if (migrated.status !== 0) process.exit(migrated.status ?? 1)

const demo = await serveDemo({ port: 8788 })
console.log(`\nDemo page: ${demo.url}\n`)

const service = spawn(
  process.execPath,
  [wrangler, 'dev', ...config, '--ip', '127.0.0.1', '--port', '8787', '--var', 'DEV:1', '--var', 'SIGNING_SECRET:local-only'],
  options
)
service.on('exit', (code) => process.exit(code ?? 0))
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => service.kill(signal))
