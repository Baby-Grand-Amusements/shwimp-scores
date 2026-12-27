// Plays the built Midnight Zoomies page against a local service. Build the game first, then:
//   ZOOMIES=../midnight-zoomies/dist/index.html npm run test:browser
import { after, before, test as every } from 'node:test'
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { periodKeys } from '../../service/src/rules.js'
import { cells, has, launch, openGame } from '../helpers/browser.js'
import { assertOneLook, film, filmed } from '../helpers/panel.js'

const file = process.env.ZOOMIES && resolve(process.env.ZOOMIES)
const test = (name, run) => every(name, { skip: !file && 'ZOOMIES is not set to a built game' }, run)
const HOME = 'https://dills122.github.io/midnight-zoomies/'
const PARTS = { backdrop: '#screen', sheet: '#sheet', result: '#content', button: '#actions button' }
const EVERYTHING = 'backdrop sheet result button entry board'

let browser
before(async () => {
  if (file) browser = await launch()
})
after(() => browser?.close())

async function setup(t, options) {
  const opened = await openGame(t, browser, { [HOME]: file }, options)
  const { page, begin, mode, advance } = opened
  await page.locator('#start:enabled').waitFor()
  const game = {
    ...opened,
    action: (name) => page.locator('#actions').getByRole('button', { name, exact: true }),
    pick: (level) => page.evaluate(`pick(${level})`),
    // Rolls until the clock is running and the round has its ticket.
    roll: () => begin(async () => {
      await page.keyboard.press('ArrowLeft')
      assert.equal(await mode(), 'run')
    }),
    // Ends the round now, as if it had been played through.
    async buzzer(points) {
      await advance(61_000)
      await page.evaluate(`score = ${points}; time = 0.01`)
      await page.waitForFunction("mode === 'end' && document.getElementById('sheet').checkVisibility({ visibilityProperty: true })")
    },
    async round(level, points) {
      await game.pick(level)
      await game.roll()
      await game.buzzer(points)
    }
  }
  return game
}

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

test('the results wait for the scoreboard and appear with it, but not for long', async (t) => {
  const { page, state, pick, roll, round, name, entry } = await setup(t)
  // Without the pop, which is the same for the whole sheet.
  await page.addStyleTag({ content: '#sheet { animation: none !important }' })
  state.delay = 150
  await film(page, PARTS)
  await round(1, 4_200)
  await page.waitForTimeout(600)
  const looks = await filmed(page, 'seen', 'places', 'rows', 'said')
  assert.equal(looks.length, 2, looks.join('\n')) // nothing, then all of it
  assert.match(looks[0], /^nothing/)
  assert.match(looks[1], new RegExp(`^${EVERYTHING} .*No scores yet`, 's'))
  await name('Ann')
  await has(entry, "You're #1 today")
  await pick(1)
  await filmed(page, 'seen')
  await roll()
  await page.waitForTimeout(100)
  await filmed(page, 'seen')
  await page.evaluate('score = 5300; time = 0.01')
  await page.waitForFunction("mode === 'end'")
  await page.waitForTimeout(1_000)
  // This round ended too soon to be posted, so the row is the one from before. It is there from the start.
  assert.match(await assertOneLook(page, 'places', 'rows', 'said'), /4,200/)

  await round(1, 6_400)
  await page.waitForTimeout(600)
  assert.match((await filmed(page, 'places', 'rows', 'said')).at(-1), /6,400.*You're #1 today/s)

  await pick(1)
  await roll()
  state.delay = 3_000
  const began = Date.now()
  await page.evaluate('time = 0.01')
  await page.locator('#sheet').waitFor({ timeout: 2_000 })
  assert.ok(Date.now() - began < 1_300, `${Date.now() - began} ms`)
})

test('a dash or Enter at the buzzer doesn’t skip results that are still on their way', async (t) => {
  const { page, state, pick, roll, mode, action } = await setup(t)
  await pick(1)
  await roll()
  state.delay = 400
  // A key can land before the next frame, so nothing unseen may have the focus even then.
  assert.equal(await page.evaluate('score = 700; end(); document.activeElement.localName'), 'body')
  await page.keyboard.press('Space')
  await page.keyboard.press('Enter')
  assert.equal(await mode(), 'end')
  await page.locator('#sheet').waitFor()
  await page.waitForTimeout(100)
  assert.equal(await page.evaluate("document.activeElement === document.querySelector('#actions button')"), true)
  await page.keyboard.press('Enter')
  assert.equal(await mode(), 'ready')
  assert.ok(await action('Floors').isHidden())
})

test('leaving while the results are still on their way shows what was asked for', async (t) => {
  const { page, state, pick, roll, mode } = await setup(t)
  await pick(1)
  await roll()
  state.delay = 500
  await page.evaluate('score = 700; time = 0.01')
  await page.waitForFunction("mode === 'end'")
  await page.evaluate('floors()')
  assert.ok(await page.locator('#sheet').isVisible())
  await page.waitForTimeout(1_200)
  assert.equal(await mode(), 'floors')
  assert.equal(await page.evaluate("document.activeElement.className"), 'floor')
})

for (const [how, act] of [
  ['the sheet itself is clicked', async ({ page }) => page.locator('#sheet').click({ position: { x: 6, y: 120 } })],
  ['a tab is clicked', async ({ board }) => board.getByRole('button', { name: 'Week' }).click()],
  ['Escape in the name box', async ({ page, entry }) => {
    await entry.getByRole('textbox').click()
    await page.keyboard.press('Escape')
    await page.evaluate('document.activeElement.blur()')
  }]
])
  test(`Enter still means another round after ${how}`, async (t) => {
    const game = await setup(t)
    await game.round(1, 700)
    await act(game)
    assert.equal(await game.mode(), 'end')
    await game.page.keyboard.press('Enter')
    assert.equal(await game.mode(), 'ready')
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

for (const [width, height, phone] of [[1280, 800], [844, 390, 3], [667, 375, 2], [568, 320, 2], [430, 932, 3], [390, 844, 3], [360, 640, 3], [320, 568, 2]])
  test(`the results and high scores fit a ${width}×${height} ${phone ? 'phone' : 'screen'}`, async (t) => {
    const { page, db, pick, roll, buzzer, round, name, rows, board, action } = await setup(t, { viewport: { width, height }, phone })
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
      // On a small stage the scores scroll, and the result and its buttons stay put beside them.
      if (stage.width > 570 && sheet.scrollHeight > sheet.clientHeight + 1) problems.push(`sheet is ${sheet.scrollHeight - sheet.clientHeight}px too tall`)
      for (const to of [sheet.scrollHeight, 0]) {
        sheet.scrollTop = to
        const button = document.querySelector('#actions button').getBoundingClientRect()
        if (button.top < box.top || button.bottom > box.bottom) problems.push(`the first button is out of sight when scrolled to ${to}`)
      }
      for (const host of document.querySelectorAll('score-board, score-entry'))
        for (const part of host.shadowRoot.querySelectorAll('*'))
          if (part.scrollWidth > part.clientWidth + 1 && getComputedStyle(part).display !== 'inline' && !part.closest('.sr')) problems.push(`${host.localName} ${part.localName} is cut off`)
      return problems.map((problem) => `${label}: ${problem}`)
    }, what)
    await page.evaluate('cfg.floors = { 1: { score: 123450, most: 30 }, 2: { score: 1, most: 40 } }')
    await round(1, 60)
    await board.scrollIntoViewIfNeeded() // it loads once it can be seen
    await has(rows, 'Rival')
    await page.waitForTimeout(250) // the sheet pops in
    const found = await fits('naming')
    await name('Tuna Queen')
    await board.scrollIntoViewIfNeeded()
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
