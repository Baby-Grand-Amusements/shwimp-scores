// What the owner's commands share: settings from .env, and Wrangler pointed at the right database.
import { spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { parseEnv } from 'node:util'

export const root = fileURLToPath(new URL('..', import.meta.url))
const wranglerScript = fileURLToPath(new URL('../node_modules/wrangler/bin/wrangler.js', import.meta.url))
const localConfig = 'service/wrangler.jsonc'
const remoteConfig = 'service/.wrangler/remote.json'

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/

export function readSettings(text) {
  const env = parseEnv(text)
  const token = env.CLOUDFLARE_API_TOKEN
  if (!token) throw new Error('CLOUDFLARE_API_TOKEN is missing from .env')
  for (const name of ['CLOUDFLARE_ACCOUNT_ID', 'CLOUDFLARE_ZONE_ID'])
    if (!/^[0-9a-f]{32}$/.test(env[name] ?? '')) throw new Error(`${name} in .env should be 32 hex characters`)
  return { token, accountId: env.CLOUDFLARE_ACCOUNT_ID, zoneId: env.CLOUDFLARE_ZONE_ID }
}

export function loadSettings() {
  let text
  try {
    text = readFileSync(new URL('../.env', import.meta.url), 'utf8')
  } catch {
    throw new Error('There is no .env file. Copy .env.example to .env and fill it in.')
  }
  return readSettings(text)
}

// Settings go to child processes through the environment, never the command line, where other
// programs on the computer could read them.
export const cloudEnv = ({ token, accountId, zoneId }) => ({
  ...process.env,
  CLOUDFLARE_API_TOKEN: token,
  CLOUDFLARE_ACCOUNT_ID: accountId,
  TF_VAR_account_id: accountId,
  TF_VAR_zone_id: zoneId,
  WRANGLER_SEND_METRICS: 'false'
})

export function databaseId(env) {
  const { status, stdout } = spawnSync('tofu', ['-chdir=infra', 'output', '-raw', 'database_id'], { cwd: root, env, encoding: 'utf8' })
  const id = stdout?.trim()
  if (status !== 0 || !UUID.test(id)) throw new Error('OpenTofu has no database id yet. Run "npm run deploy" first.')
  return id
}

// The checked-in Wrangler file is for local use, so the live database's id goes in an ignored copy.
export function writeRemoteConfig(id) {
  mkdirSync(new URL('../service/.wrangler/', import.meta.url), { recursive: true })
  const config = {
    name: 'shwimp-scores',
    compatibility_date: '2026-12-01',
    send_metrics: false,
    d1_databases: [{ binding: 'DB', database_name: 'shwimp-scores', database_id: id, migrations_dir: '../migrations' }]
  }
  writeFileSync(new URL('../service/.wrangler/remote.json', import.meta.url), JSON.stringify(config, null, 2))
  return remoteConfig
}

export const wrangler = (args, options = {}) =>
  spawnSync(process.execPath, [wranglerScript, ...args], { cwd: root, encoding: 'utf8', ...options })

export function queryDatabase(sql, { local }) {
  const env = local ? { ...process.env, WRANGLER_SEND_METRICS: 'false' } : cloudEnv(loadSettings())
  const config = local ? localConfig : writeRemoteConfig(databaseId(env))
  const { status, stdout, stderr } = wrangler(
    ['d1', 'execute', 'DB', local ? '--local' : '--remote', '--yes', '--json', '--config', config, '--command', sql],
    { env }
  )
  if (status !== 0) throw new Error(stderr.trim() || stdout.trim() || 'Wrangler could not reach the database.')
  return JSON.parse(stdout)[0].results
}
