// Plays the built Midnight Zoomies page against a local service. Build the game first, then:
//   ZOOMIES=../midnight-zoomies/dist/index.html npm run test:browser
import { after, before, test as every } from 'node:test'
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { periodKeys } from '../../service/src/rules.js'
import { launch, openDemo } from '../helpers/browser.js'

const file = process.env.ZOOMIES && resolve(process.env.ZOOMIES)
const test = (name, run) => every(name, { skip: !file && 'ZOOMIES is not set to a built game' }, run)
const HOME = 'https://dills122.github.io/midnight-zoomies/'

let browser
before(async () => {
  if (file) browser = await launch()
})
after(() => browser?.close())

async function setup(t, { viewport = { width: 1280, height: 800 }, down = false } = {}) {
  const failures = []
  const context = await openDemo(t, browser, 'about:blank', {
    viewport,
    live: /^https:\/\/scores\.shwimp\.dev\//,
    dev: false,
    // The game at its real address, and nothing else from outside.
    prepare: async (profile) => {
      await profile.route('**/*', (route) => (route.request().url().startsWith('data:') ? route.continue() : route.abort()))
      await profile.route(HOME, (route) => route.fulfill({ path: file, contentType: 'text/html; charset=utf-8' }))
    }
  })
  const { page, state, advance } = context
  state.down = down
  page.on('console', (message) => {
    // Chrome itself notes every request that fails. Anything else is the game's own trouble.
    const ours = message.location().url.startsWith('https://scores.shwimp.dev/') && message.text().startsWith('Failed to load resource')
    if (message.type() === 'error' && !ours && !message.location().url.endsWith('/favicon.ico')) failures.push(message.text())
  })
  t.after(() => assert.deepEqual([...failures, ...state.errors], []))
  await page.goto(HOME)
  await page.locator('#start:enabled').waitFor()

  const entry = page.locator('score-entry')
  const count = (line) => state.requests.filter((request) => request === line).length
  const game = {
    ...context, entry, count,
    board: page.locator('score-board'),
    rows: page.locator('score-board tbody tr'),
    action: (name) => page.locator('#actions').getByRole('button', { name, exact: true }),
    mode: () => page.evaluate('mode'),
    pick: (level) => page.evaluate(`pick(${level})`),
    // Rolls until the clock is running and the round has its ticket.
    async roll() {
      const before = count('POST /v1/runs')
      await page.keyboard.press('ArrowLeft')
      assert.equal(await game.mode(), 'run')
      for (let i = 0; i < 100 && !state.down && count('POST /v1/runs') === before; i++) await page.waitForTimeout(20)
      if (!state.down) await page.waitForTimeout(100)
    },
    // Ends the round now, as if it had been played through.
    async buzzer(points) {
      await advance(61_000)
      await page.evaluate(`score = ${points}; time = 0.01`)
      await page.waitForFunction("mode === 'end'")
    },
    async round(level, points) {
      await game.pick(level)
      await game.roll()
      await game.buzzer(points)
    },
    async name(handle) {
      await entry.getByRole('textbox').fill(handle)
      await entry.getByRole('button', { name: 'Save', exact: true }).click()
      await entry.getByRole('textbox').waitFor({ state: 'hidden' })
    }
  }
  return game
}

const has = (locator, text) => locator.filter({ hasText: text }).first().waitFor({ timeout: 5_000 })
const cells = (rows) => rows.evaluateAll((all) => all.map((row) => [...row.cells].map((cell) => cell.innerText.trim())))

test('finishing Cart Attack posts to cart-attack; Classic posts to classic', async (t) => {
  const { db, page, round, name, entry, rows, board } = await setup(t)
  await round(1, 4_200)
  assert.equal(await board.getAttribute('board'), 'cart-attack')
  await name('Tuna Queen')
  await has(entry, "You're #1 today")
  await has(rows, 'Tuna Queen')
  assert.deepEqual(await cells(rows), [['1', 'Tuna Queen you', '4,200']])

  await round(0, 9_000)
  await has(entry, "You're #1 today")
  assert.equal(await board.getAttribute('board'), 'classic')
  for (const [level, slug, points] of [[2, 'soda-slide', 5_000], [3, 'pinball-panic', 6_000]]) {
    await round(level, points)
    await has(entry, "You're #1 today")
    assert.equal(await board.getAttribute('board'), slug)
  }
  const { results } = await db.prepare("SELECT board_key, value FROM bests WHERE period = 'all' ORDER BY value").all()
  assert.deepEqual(results, [
    { board_key: 'midnight-zoomies/cart-attack@1', value: 4_200 },
    { board_key: 'midnight-zoomies/soda-slide@1', value: 5_000 },
    { board_key: 'midnight-zoomies/pinball-panic@1', value: 6_000 },
    { board_key: 'midnight-zoomies/classic@1', value: 9_000 }
  ])
  assert.equal(await page.evaluate('cfg.best'), 9_000) // the game's own bests are still kept
})

test('typing “r p wasd” with spaces in the handle box, then Enter, stays on the results screen', async (t) => {
  const { page, round, entry, mode, count } = await setup(t)
  await round(1, 4_200)
  assert.equal(await page.evaluate("document.activeElement === id('actions').firstChild"), true) // as before
  await entry.getByRole('textbox').click()
  await page.keyboard.type('r p wasd')
  await page.keyboard.press('Enter')
  await has(entry, "You're #1 today")
  assert.equal(await entry.getByText('Playing as').innerText(), 'Playing as r p wasd')
  assert.equal(await mode(), 'end')
  assert.ok(await page.locator('#screen').isVisible())
  assert.equal(count('POST /v1/runs'), 1)
  assert.deepEqual(await page.evaluate('[...keys]'), [])
})

test('with the service blocked: a full round, the results screen and local best all work, with no console errors', async (t) => {
  const { page, round, entry, board, action, mode } = await setup(t, { down: true })
  await round(1, 4_200)
  assert.equal(await page.locator('.total').innerText(), '4,200 PTS')
  await has(entry, 'Scores are napping')
  await has(board, 'Your best: 4,200')
  assert.equal(await page.evaluate('cfg.floors[1].score'), 4_200)
  assert.equal(await page.evaluate("JSON.parse(localStorage.getItem('shwimp-zoomies-v1')).floors[1].score"), 4_200)
  await action('TRY AGAIN').click()
  assert.equal(await mode(), 'ready')
  assert.ok(await page.locator('#screen').isHidden())
})

test('retrying mid-round never posts the abandoned round', async (t) => {
  const { page, pick, roll, buzzer, name, entry, rows, action, count } = await setup(t)
  await pick(1)
  await roll()
  await page.evaluate('score = 90000')
  await page.keyboard.press('Escape')
  await action('Restart').click()
  await roll()
  await buzzer(700)
  await name('Ann')
  await has(entry, "You're #1 today")
  await has(rows, 'Ann')
  assert.deepEqual([count('POST /v1/runs'), count('POST /v1/scores')], [2, 1])
  assert.deepEqual(await cells(rows), [['1', 'Ann you', '700']])
})

test('pausing keeps the same run', async (t) => {
  const { page, pick, roll, buzzer, action, count, mode } = await setup(t)
  await pick(1)
  await roll()
  await page.keyboard.press('p')
  assert.equal(await mode(), 'pause')
  await action('RESUME').click()
  await buzzer(700)
  assert.equal(count('POST /v1/runs'), 1)
})

test('High scores opens from the floor picker and switches between the four boards', async (t) => {
  const { page, round, name, entry, rows, board, action, mode } = await setup(t)
  await round(2, 5_000)
  await name('Ann')
  await has(entry, "You're #1 today")
  await action('Title').click()
  await page.locator('#start').click()
  await action('High scores').click()
  const floor = (name) => page.locator('.wings').getByRole('button', { name, exact: true })
  const pressed = () => page.locator('.wings button[aria-pressed=true]').allInnerTexts()
  assert.deepEqual(await page.locator('.wings button').allInnerTexts(), ['Cart Attack', 'Soda Slide', 'Pinball Panic', 'Classic'])
  assert.deepEqual(await pressed(), ['Cart Attack'])
  await has(board, 'No scores yet. Be the first!')
  await floor('Soda Slide').click()
  assert.deepEqual(await pressed(), ['Soda Slide'])
  await has(rows, 'Ann')
  await floor('Classic').click()
  assert.equal(await board.getAttribute('board'), 'classic')
  assert.equal(await board.count(), 1)
  await page.keyboard.press('Escape')
  assert.equal(await mode(), 'floors')
  await page.keyboard.press('Escape')
  assert.equal(await mode(), 'title')
})

test('nothing on High scores moves when the floor changes', async (t) => {
  const { page, round, name, entry, rows, board, state } = await setup(t)
  await round(2, 5_000)
  await name('Ann')
  await has(entry, "You're #1 today")
  await page.evaluate('floors(); highScores()')
  await has(rows, 'Ann')
  await page.waitForTimeout(250) // the sheet pops in
  state.delay = 120
  await page.evaluate(() => {
    window.places = new Set()
    const place = (element) => Object.values(element.getBoundingClientRect().toJSON()).map(Math.round).join()
    const frame = () => {
      window.places.add(`sheet ${place(id('sheet'))} board ${place($('score-board'))} tabs ${place($('.wings'))}`)
      requestAnimationFrame(frame)
    }
    frame()
  })
  for (const [floor, shown] of [['Pinball Panic', 'No scores yet'], ['Classic', 'No scores yet'], ['Soda Slide', 'Ann'], ['Cart Attack', 'No scores yet']]) {
    await page.locator('.wings').getByRole('button', { name: floor, exact: true }).click()
    await has(shown === 'Ann' ? rows : board, shown)
    await page.waitForTimeout(200)
  }
  assert.equal((await page.evaluate(() => [...window.places])).length, 1)
})

for (const [width, height] of [[1280, 800], [844, 390], [390, 844]])
  test(`the results and high scores fit a ${width}×${height} screen`, async (t) => {
    const { page, db, pick, roll, buzzer, round, name, rows, action } = await setup(t, { viewport: { width, height } })
    // Ten rivals ahead, so the player's own row shows below the top five.
    await db.batch(Array.from({ length: 10 }, (_, i) => `rival${i}`).flatMap((id, i) => [
      db.prepare("INSERT INTO people (id, handle, fold, owner_key, created_at) VALUES (?1, ?2, ?2, ?1, 0)").bind(id, `WWWW Rival WWW ${i}`),
      ...Object.values(periodKeys(Date.now())).map((period) =>
        db.prepare("INSERT INTO bests (board_key, period, person_id, value, sort_value, achieved_at, run_id) VALUES ('midnight-zoomies/cart-attack@1', ?1, ?2, ?3, -?3, 0, ?2)").bind(period, id, 190_000 - i))
    ]))
    const fits = (what) => page.evaluate((label) => {
      const stage = document.querySelector('main').getBoundingClientRect()
      const sheet = document.getElementById('sheet')
      const box = sheet.getBoundingClientRect()
      const problems = []
      if (box.top < stage.top - 1 || box.bottom > stage.bottom + 1 || box.left < stage.left - 1 || box.right > stage.right + 1) problems.push('sheet leaves the stage')
      if (sheet.scrollWidth > sheet.clientWidth + 1) problems.push('sheet scrolls sideways')
      if (innerWidth > innerHeight && sheet.scrollHeight > sheet.clientHeight + 1) problems.push(`sheet is ${sheet.scrollHeight - sheet.clientHeight}px too tall`)
      const button = document.querySelector('#actions button').getBoundingClientRect()
      if (button.top < box.top || button.bottom > box.bottom) problems.push('the first button is out of sight')
      for (const host of document.querySelectorAll('score-board, score-entry'))
        for (const part of host.shadowRoot.querySelectorAll('*'))
          if (part.scrollWidth > part.clientWidth + 1 && getComputedStyle(part).display !== 'inline' && !part.closest('.sr')) problems.push(`${host.localName} ${part.localName} is cut off`)
      return problems.map((problem) => `${label}: ${problem}`)
    }, what)
    await page.evaluate('cfg.floors = { 1: { score: 123450, most: 30 }, 2: { score: 1, most: 40 } }')
    await round(1, 60)
    await has(rows, 'Rival')
    await page.waitForTimeout(250) // the sheet pops in
    const found = await fits('naming')
    await name('Tuna Queen')
    await has(rows, 'Tuna Queen')
    found.push(...(await fits('posted')))
    await pick(1)
    await roll()
    await page.evaluate('broken = 40; goal = true') // a cleared floor offers four buttons
    await buzzer(170_000)
    await page.waitForTimeout(250)
    assert.equal(await page.locator('#actions button').count(), 4)
    found.push(...(await fits('cleared')))
    await action('Floors').click()
    await action('High scores').click()
    await has(rows, 'Rival')
    await page.waitForTimeout(250)
    found.push(...(await fits('high scores')))
    assert.deepEqual(found, [])
  })
