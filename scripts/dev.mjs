// Runs the service (port 8787) and the demo page (port 8788) on this computer, with the demo boards.
// Its scores stay in demo/.local.
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { serveDemo } from './demo-server.mjs'

const command = fileURLToPath(new URL('../node_modules/@scorecade/cloudflare/dist/cli.js', import.meta.url))
const demo = await serveDemo({ port: 8788 })
console.log(`\nDemo page: ${demo.url}\n`)

const service = spawn(process.execPath, [command, 'dev', '8787'], { cwd: fileURLToPath(new URL('../demo', import.meta.url)), stdio: 'inherit' })
service.on('exit', (code) => process.exit(code ?? 0))
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => service.kill(signal))
