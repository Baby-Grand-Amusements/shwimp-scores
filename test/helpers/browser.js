import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { chromium, firefox, webkit } from 'playwright'
import { startService } from './service.js'

export { serveDemo } from '../../scripts/demo-server.mjs'

const SERVICE = /^http:\/\/127\.0\.0\.1:8787\//

// Playwright's own Chromium if it is installed, otherwise the Chrome on this computer.
// BROWSER=webkit plays in Safari's engine instead, and BROWSER=firefox in Firefox's. BROWSER_PATH: another copy of it.
export function launch() {
  const other = { firefox, webkit }[process.env.BROWSER]
  if (other) return other.launch({ executablePath: process.env.BROWSER_PATH || undefined })
  const executablePath = [process.env.CHROMIUM_PATH, '/opt/pw-browsers/chromium', chromium.executablePath()].find(
    (path) => path && existsSync(path)
  )
  return chromium.launch(executablePath ? { executablePath } : { channel: 'chrome' })
}

// One browser profile talking to its own service. The page's address for the service never changes;
// its requests are redirected here instead. live: that address. prepare: more routes for the page.
// phone: how many device pixels make one CSS pixel, for a touch screen.
export async function openDemo(t, browser, address, { viewport, phone, live = SERVICE, dev = true, prepare } = {}) {
  const service = await startService({ dev })
  let context
  t.after(async () => {
    await context?.close()
    await service.close()
  })
  context = await browser.newContext({
    ...(viewport && { viewport }),
    ...(phone && { deviceScaleFactor: phone, isMobile: true, hasTouch: true })
  })
  context.setDefaultTimeout(5_000)
  context.setDefaultNavigationTimeout(30_000) // some games are large
  const state = { down: false, fail: null, delay: 0, requests: [], answered: [], errors: [] } // fail: one path that is out of reach
  await prepare?.(context)
  await context.route(live, async (route) => {
    const request = route.request()
    state.requests.push(`${request.method()} ${new URL(request.url()).pathname}`)
    if (state.delay) await new Promise((resolve) => setTimeout(resolve, state.delay))
    if (state.down || new URL(request.url()).pathname === state.fail) return route.abort()
    try {
      // Cloudflare adds the visitor's address.
      const headers = { ...await request.allHeaders(), 'cf-connecting-ip': '198.51.100.7' }
      await route.fulfill({ response: await route.fetch({ url: request.url().replace(live, `${service.url}/`), headers }) })
      state.answered.push(`${request.method()} ${new URL(request.url()).pathname}`)
    } catch {
      // The page closed while the request was on its way.
    }
  })
  const open = async () => {
    const page = await context.newPage()
    page.on('pageerror', (error) => state.errors.push(error.message))
    await page.goto(address)
    return page
  }
  const page = await open()
  // Plays a run through the library, as a game would.
  const play = (scores, on = page) =>
    on.evaluate((values) => window.ShwimpScores.create({ game: 'demo' }).start().finish(values), scores)
  // Adds a rival's score straight to the service.
  let rivals = 0
  async function rival(handle, value, board = 'points') {
    const headers = {
      origin: 'null',
      'content-type': 'application/json',
      'cf-connecting-ip': `203.0.113.${++rivals}`,
      authorization: `Player ${String(rivals).padStart(32, 'a')}`
    }
    const send = async (method, path, body) => (await fetch(service.url + path, { method, headers, body: JSON.stringify(body) })).json()
    await send('PUT', '/v1/player', { handle })
    const { ticket } = await send('POST', '/v1/runs', { game: 'demo' })
    return send('POST', '/v1/scores', { ticket, scores: { [board]: value } })
  }
  return { ...service, state, context, page, open, play, rival }
}

// A finished game page at its real address, playing against a local service. files: address → built page.
// Fails the test if the game logs an error of its own.
export async function openGame(t, browser, files, { viewport = { width: 1280, height: 800 }, phone, down = false } = {}) {
  const failures = []
  const context = await openDemo(t, browser, 'about:blank', {
    viewport,
    phone,
    live: /^https:\/\/scores\.shwimp\.dev\//,
    dev: false,
    // Nothing else from outside.
    prepare: async (profile) => {
      await profile.route('**/*', (route) => (route.request().url().startsWith('data:') ? route.continue() : route.abort()))
      for (const [address, path] of Object.entries(files))
        await profile.route(address, (route) => route.fulfill({ path, contentType: 'text/html; charset=utf-8' }))
    }
  })
  const { page, state } = context
  state.down = down
  page.on('console', (message) => {
    // Chrome itself notes every request that fails. Anything else is the game's own trouble.
    const ours = message.location().url.startsWith('https://scores.shwimp.dev/') && message.text().startsWith('Failed to load resource')
    if (message.type() === 'error' && !ours && !message.location().url.endsWith('/favicon.ico')) failures.push(message.text())
  })
  t.after(() => assert.deepEqual([...failures, ...state.errors], []))
  await page.goto(Object.keys(files)[0])

  const entry = page.locator('score-entry')
  const count = (line) => state.requests.filter((request) => request === line).length
  return {
    ...context, entry, count,
    board: page.locator('score-board'),
    rows: page.locator('score-board tbody tr'),
    mode: () => page.evaluate('mode'),
    // Does what begins a round, then waits until the round has its ticket.
    async begin(act) {
      const tickets = () => state.answered.filter((request) => request === 'POST /v1/runs').length
      const before = tickets()
      await act()
      for (let i = 0; i < 250 && !state.down && tickets() === before; i++) await page.waitForTimeout(20)
      if (!state.down) await page.waitForTimeout(50) // for the page to read it
    },
    async name(handle) {
      await entry.getByRole('textbox').fill(handle)
      await entry.getByRole('button', { name: 'Save', exact: true }).click()
      await entry.getByRole('textbox').waitFor({ state: 'hidden' })
    }
  }
}

export const has = (locator, text) => locator.filter({ hasText: text }).first().waitFor({ timeout: 5_000 })
export const cells = (rows) => rows.evaluateAll((all) => all.map((row) => [...row.cells].map((cell) => cell.innerText.trim())))
