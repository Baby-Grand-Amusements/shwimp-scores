// Deploys and checks the live service. Run by the owner, on the computer that holds the OpenTofu state.
import { spawnSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { cloudEnv, databaseId, loadSettings, root, wrangler, writeRemoteConfig } from './cloud.mjs'

const USAGE = `Usage: node scripts/ops.mjs <plan | apply | migrate | deploy | smoke>`

const LIVE = 'https://scores.shwimp.dev'
const BOARD = '/v1/boards/midnight-zoomies/classic'
const ORIGIN = 'https://dills122.github.io'

const FALLBACK =
  'Every request got through, so the rate limiter is not working on this plan. ' +
  'Before any game goes live, count recent runs in D1 instead (design, "Infrastructure").'

// The steps of each action. The tools are passed in so that tests can record them.
export async function operate(action, { run, migrate, hasDatabase, smoke, source }) {
  const tofu = (...args) => run('tofu', ['-chdir=infra', ...args])
  // OpenTofu reads the built Worker even to make a plan.
  const prepare = () => {
    run('npm', ['run', 'build'])
    tofu('init')
  }
  const actions = {
    plan() {
      prepare()
      tofu('plan')
    },
    apply() {
      prepare()
      tofu('apply')
    },
    migrate,
    smoke,
    async deploy() {
      run('npm', ['test'])
      prepare()
      // The first time, the tables have to exist before the Worker does.
      if (!hasDatabase()) tofu('apply', '-target=cloudflare_d1_database.scores')
      migrate()
      tofu('apply')
      await smoke()
    }
  }
  // The tests and the build run next to the token and the state, so never run someone else's.
  if (['apply', 'migrate', 'deploy'].includes(action)) {
    const { merged, clean } = source()
    if (!merged || !clean) throw new Error('Only committed code that is on main can go live. Merge it first.')
  }
  await actions[action]()
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// Checks a running service from the outside. workersDev: its workers.dev address, if the account has one.
export async function smoke({ url = LIVE, workersDev, patience = 180_000 }) {
  const get = (address, origin = ORIGIN) => fetch(address + BOARD, { headers: { origin }, signal: AbortSignal.timeout(10_000) })
  const attempt = async (check) => {
    try {
      return await check()
    } catch {
      return false
    }
  }
  let lost = false
  const loads = async () => {
    lost = false
    const response = await get(url).catch((error) => {
      lost = ['ENOTFOUND', 'EAI_AGAIN'].includes(error.cause?.code)
      throw error
    })
    return response.status === 200 && Array.isArray((await response.json()).rows)
  }

  // A new address can take a few minutes to get its certificate.
  const until = Date.now() + patience
  let loaded = await attempt(loads)
  while (!loaded && Date.now() < until) {
    await sleep(5_000)
    loaded = await attempt(loads)
  }
  // Nothing below can be checked, and the service itself may be fine.
  if (!loaded && lost)
    return [
      {
        name: 'this computer can find the address',
        ok: false,
        detail:
          `no DNS answer for ${new URL(url).hostname}. After a first deploy, networks can repeat an old ` +
          '"no such name" for about 30 minutes. Wait, then run: npm run smoke'
      }
    ]

  const refused = await attempt(async () => (await get(url, 'https://example.com')).status === 403)
  const answers = workersDev && (await attempt(async () => (await get(workersDev)).ok))

  // Posts without a player key: refused, but counted first. Well past the limit of 120 for a
  // connection, because the limiter is approximate and counts per location.
  const post = () =>
    attempt(async () => {
      const response = await fetch(`${url}/v1/scores`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: '{}',
        signal: AbortSignal.timeout(10_000)
      })
      await response.arrayBuffer()
      return response.status
    })
  const statuses = []
  for (let i = 0; i < 12; i++) statuses.push(...(await Promise.all(Array.from({ length: 25 }, post))))
  const slowed = statuses.includes(429)

  return [
    { name: 'a board loads', ok: loaded, detail: `${url}${BOARD}` },
    { name: 'other websites are refused', ok: refused, detail: 'a request from https://example.com' },
    { name: 'workers.dev is off', ok: !answers, detail: workersDev ?? 'this account has no workers.dev address' },
    {
      name: 'the rate limiter works',
      ok: slowed,
      detail: slowed || !statuses.includes(401) ? '300 quick requests' : FALLBACK
    }
  ]
}

async function workersDevAddress({ token, accountId }) {
  const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${accountId}/workers/subdomain`, {
    headers: { authorization: `Bearer ${token}` }
  })
  const subdomain = (await response.json()).result?.subdomain
  return subdomain ? `https://shwimp-scores.${subdomain}.workers.dev` : null
}

function realTools() {
  const settings = loadSettings()
  const env = cloudEnv(settings)
  const check = (command, { status, error }) => {
    if (error?.code === 'ENOENT') throw new Error(`${command} isn't installed.`)
    if (status !== 0) throw new Error(`${command} stopped. Nothing after it was run.`)
  }
  return {
    // Only OpenTofu and Wrangler are given the Cloudflare token.
    run: (command, args) =>
      check(command, spawnSync(command, args, { cwd: root, stdio: 'inherit', env: command === 'tofu' ? env : process.env })),
    migrate: () =>
      check('wrangler', wrangler(['d1', 'migrations', 'apply', 'DB', '--remote', '--config', writeRemoteConfig(databaseId(env))], { stdio: 'inherit', env })),
    hasDatabase() {
      try {
        return Boolean(databaseId(env))
      } catch {
        return false
      }
    },
    source() {
      const git = (...args) => spawnSync('git', args, { cwd: root, encoding: 'utf8' })
      return {
        merged: git('merge-base', '--is-ancestor', 'HEAD', 'main').status === 0,
        clean: git('status', '--porcelain').stdout === ''
      }
    },
    async smoke() {
      console.log('\nChecking the live service. A new address can take a few minutes.')
      const results = await smoke({ workersDev: await workersDevAddress(settings) })
      for (const { name, ok, detail } of results) console.log(`${ok ? '✔' : '✖'} ${name} (${detail})`)
      if (results.some(({ ok }) => !ok)) throw new Error('Not every check passed, so don’t connect a game yet.')
      console.log('All good. Your own connection is slowed down for a minute after this check.')
    }
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const action = process.argv[2]
  try {
    if (!['plan', 'apply', 'migrate', 'deploy', 'smoke'].includes(action)) throw new Error(USAGE)
    await operate(action, realTools())
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
