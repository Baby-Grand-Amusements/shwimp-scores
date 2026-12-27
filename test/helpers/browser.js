import { existsSync } from 'node:fs'
import { chromium } from 'playwright'
import { startService } from './service.js'

export { serveDemo } from '../../scripts/demo-server.mjs'

const SERVICE = /^http:\/\/127\.0\.0\.1:8787\//

// Playwright's own Chromium if it is installed, otherwise the Chrome on this computer.
export function launch() {
  const executablePath = [process.env.CHROMIUM_PATH, '/opt/pw-browsers/chromium', chromium.executablePath()].find(
    (path) => path && existsSync(path)
  )
  return chromium.launch(executablePath ? { executablePath } : { channel: 'chrome' })
}

// One browser profile talking to its own service. The page's address for the service never changes;
// its requests are redirected here instead. live: that address. prepare: more routes for the page.
export async function openDemo(t, browser, address, { viewport, live = SERVICE, dev = true, prepare } = {}) {
  const service = await startService({ dev })
  const context = await browser.newContext(viewport && { viewport })
  t.after(async () => {
    await context.close()
    await service.close()
  })
  context.setDefaultTimeout(5_000)
  const state = { down: false, fail: null, delay: 0, requests: [], errors: [] } // fail: one path that is out of reach
  await prepare?.(context)
  await context.route(live, async (route) => {
    const request = route.request()
    state.requests.push(`${request.method()} ${new URL(request.url()).pathname}`)
    if (state.delay) await new Promise((resolve) => setTimeout(resolve, state.delay))
    if (state.down || new URL(request.url()).pathname === state.fail) return route.abort()
    try {
      await route.fulfill({ response: await route.fetch({ url: request.url().replace(live, `${service.url}/`) }) })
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
