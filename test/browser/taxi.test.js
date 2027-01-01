// Plays the built Snow Taxi page against a local service. Build the game first, then:
//   TAXI=../shwimps-snow-taxi/dist/index.html npm run test:browser
import { after, before, test as every } from 'node:test'
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { cells, has, launch, openGame } from '../helpers/browser.js'
import { periodKeys } from '../helpers/panel.js'

const built = (name) => process.env[name] && resolve(process.env[name])
const [file, zoomies] = [built('TAXI'), built('ZOOMIES')]
const test = (name, run) => every(name, { skip: !file && 'TAXI is not set to a built game' }, run)
const HOME = 'https://baby-grand-amusements.github.io/shwimps-snow-taxi/'
const ZOOMIES_HOME = 'https://baby-grand-amusements.github.io/midnight-zoomies/'

let browser
before(async () => {
  if (file) browser = await launch()
})
after(() => browser?.close())

const loaded = (page) => page.waitForFunction("typeof mode === 'string' && document.getElementById('pause').onclick !== null")

async function setup(t, options) {
  const opened = await openGame(t, browser, { [HOME]: file, ...(zoomies && { [ZOOMIES_HOME]: zoomies }) }, options)
  const { page, begin, mode, advance } = opened
  await loaded(page)
  const game = {
    ...opened,
    panel: page.locator('.panel'),
    button: (name) => page.locator('.panel').getByRole('button', { name, exact: true }),
    // Sets off, and waits until the ride has its ticket.
    drive: () => begin(async () => {
      await page.keyboard.press('ArrowUp')
      assert.equal(await mode(), 'play')
    }),
    // Has all eight cats on the red mat after this many seconds, in one train.
    async deliver(seconds) {
      await advance(seconds * 1000)
      await page.evaluate((time) => {
        for (const cat of waiting.splice(0)) queue.push(Object.assign(cat, { x: 208, y: 90 }))
        Object.assign(player, { x: 208, y: 90 })
        elapsed = time
      }, seconds)
      await page.waitForFunction("mode === 'finish' || mode === 'won'")
    },
    async ride(seconds) {
      await game.drive()
      await game.deliver(seconds)
      await page.waitForFunction("mode === 'won'")
    }
  }
  return game
}

test('a win posts coins and time from one run, and both boards show it', async (t) => {
  const { db, page, ride, name, entry, rows, board, button, count } = await setup(t)
  await ride(38)
  await name('Tuna Queen')
  await has(entry, 'Coins: #1 today. Fastest ride: #1 today.')
  await has(rows, 'Tuna Queen')
  assert.deepEqual(await cells(rows), [['1', 'Tuna Queen you', '1,710']]) // 1,640 in fares and 70 for speed
  await button('Fastest ride').click()
  await has(rows, '0:38.0')
  assert.deepEqual(await cells(rows), [['1', 'Tuna Queen you', '0:38.0']])
  assert.equal(await board.getAttribute('board'), 'time')
  assert.deepEqual([count('POST /v1/runs'), count('POST /v1/scores')], [1, 1])

  const { results } = await db.prepare("SELECT board_key, value FROM bests WHERE period = 'all' ORDER BY board_key").all()
  const time = await page.evaluate('Math.round(elapsed * 1000)')
  assert.deepEqual(results, [
    { board_key: 'shwimps-snow-taxi/coins@1', value: 1_710 },
    { board_key: 'shwimps-snow-taxi/time@1', value: time }
  ])
  assert.equal(await page.evaluate("localStorage.getItem('shwimpSnowTaxi1')"), '1710') // the game's own best is still kept
})

every('a handle set in Midnight Zoomies is already known here', { skip: !(file && zoomies) && 'TAXI and ZOOMIES are not both set' }, async (t) => {
  const { page, ride, entry, rows } = await setup(t)
  await page.goto(ZOOMIES_HOME)
  await page.locator('#start:enabled').waitFor()
  assert.deepEqual(await page.evaluate("scores.setHandle('Tuna Queen')"), { ok: true })
  await page.goto(HOME)
  await loaded(page)
  await ride(38)
  await has(entry, 'Coins: #1 today.')
  assert.equal(await entry.getByText('Playing as').innerText(), 'Playing as Tuna Queen')
  assert.ok(await entry.getByRole('textbox').isHidden())
  await has(rows, 'Tuna Queen')
})

test('typing R, Space or Enter in the handle box does not restart the game', async (t) => {
  const { page, ride, entry, panel, mode, count } = await setup(t)
  await ride(38)
  await entry.getByRole('textbox').click()
  await page.keyboard.type('r p wasd')
  await page.keyboard.press('Enter')
  await has(entry, 'Coins: #1 today.')
  assert.equal(await entry.getByText('Playing as').innerText(), 'Playing as r p wasd')
  assert.equal(await mode(), 'won')
  assert.ok(await panel.isVisible())
  assert.equal(count('POST /v1/runs'), 1)
  assert.deepEqual(await page.evaluate('[...keys]'), [])
})

test('the board switch works from the keyboard, and Enter still starts another shift', async (t) => {
  const { page, ride, board, button, mode } = await setup(t)
  await ride(38)
  const pressed = () => page.locator('.boards button[aria-pressed=true]').allInnerTexts()
  assert.deepEqual(await pressed(), ['Coins'])
  await button('Coins').focus()
  for (const [key, name, id] of [['Enter', 'Fastest ride', 'time'], ['Space', 'Coins', 'coins']]) {
    await page.keyboard.press(id === 'time' ? 'Alt+Tab' : 'Alt+Shift+Tab') // Safari's Tab skips buttons without Alt
    await page.keyboard.press(key)
    assert.deepEqual([await mode(), await pressed(), await board.getAttribute('board')], ['won', [name], id])
  }
  await button('Fastest ride').click() // with the mouse, so Enter is not meant for the button
  await page.keyboard.press('Enter')
  assert.equal(await mode(), 'ready')
  assert.ok(await page.locator('#overlay').isHidden())
})

test('pausing and resuming keeps one run; restarting starts another', async (t) => {
  const { page, drive, deliver, name, entry, rows, board, button, mode, count } = await setup(t)
  await page.keyboard.press('p') // a look at the help before setting off
  await page.keyboard.press('p')
  assert.equal(count('POST /v1/runs'), 0)
  await drive()
  await page.keyboard.press('p')
  assert.equal(await mode(), 'paused')
  assert.deepEqual([await entry.isVisible(), await board.isVisible(), await button('Coins').isVisible()], [false, false, false])
  await button('Resume').click()
  await page.keyboard.press('ArrowUp')
  assert.equal(await mode(), 'play')
  assert.equal(count('POST /v1/runs'), 1)

  await page.keyboard.press('p')
  await button('Restart').click()
  await drive()
  await deliver(40)
  await page.waitForFunction("mode === 'won'")
  await name('Ann')
  await has(rows, 'Ann')
  assert.deepEqual([count('POST /v1/runs'), count('POST /v1/scores')], [2, 1])

  await button('Play again').click()
  await drive()
  await page.keyboard.press('p')
  assert.deepEqual([await entry.isVisible(), await board.isVisible(), await button('Coins').isVisible()], [false, false, false])
  assert.equal(count('POST /v1/scores'), 1)
})

test('with the service blocked, winning and playing again work as before, with no console errors', async (t) => {
  const { page, ride, entry, board, button, mode } = await setup(t, { down: true })
  await ride(38)
  assert.match(await page.locator('#summary').innerText(), /1710 coins.*New best!/)
  await has(entry, 'Scores are napping')
  await has(board, 'Your best: 1,710')
  await button('Fastest ride').click()
  await has(board, 'Your best: 0:38.0')
  await button('Play again').click()
  assert.equal(await mode(), 'ready')
  await ride(40)
  assert.match(await page.locator('#summary').innerText(), /1690 coins.*Best 1710/)
})

// What the win panel looks like on every frame it can be seen.
const film = (page) => page.evaluate(() => {
  const place = (element) => Object.values(element.getBoundingClientRect().toJSON()).map((side) => Math.round(side)).join()
  const seen = (element) => (element.checkVisibility() ? `${element.innerText.trim()} at ${getComputedStyle(element).opacity}` : '')
  const inside = (name, part) => document.querySelector(name).shadowRoot.querySelector(part)
  window.frames = []
  const frame = () => {
    const panel = document.querySelector('.panel')
    if (panel.checkVisibility({ visibilityProperty: true }) && panel.classList.contains('won'))
      window.frames.push({
        panel: `panel ${place(panel)} button ${place(document.getElementById('resume'))}`,
        board: place(document.querySelector('score-board')),
        rows: inside('score-board', 'tbody').innerText,
        said: [seen(inside('score-entry', 'p')), seen(inside('score-board', '.rows > p'))].join(' / ')
      })
    requestAnimationFrame(frame)
  }
  frame()
})
// The different values these had since the last call, in order.
const filmed = (page, ...keys) => page.evaluate((keys) => {
  const looks = window.frames.map((frame) => keys.map((key) => frame[key]).join(' | '))
  window.frames = []
  return looks.filter((look, index) => look !== looks[index - 1])
}, keys)

test('everything is in place when the win panel appears, even on a slow connection', async (t) => {
  const { page, state, ride, name, entry, button } = await setup(t)
  state.delay = 250
  await film(page)
  await ride(38)
  await page.waitForTimeout(600)
  const first = await filmed(page, 'panel', 'board', 'rows', 'said')
  assert.equal(first.length, 1, first.join('\n'))
  await name('Ann')
  await has(entry, 'Coins: #1 today.')
  await button('Play again').click()
  await filmed(page)
  await ride(36)
  await page.waitForTimeout(600)
  const second = await filmed(page, 'panel', 'board', 'rows', 'said')
  assert.equal(second.length, 1, second.join('\n'))
  assert.match(second[0], /1,730.*Coins: #1 today/s)
})

test('the whole win panel appears at once, and nothing of it shows during the cheering', async (t) => {
  const { page, state, ride, name, button } = await setup(t)
  await page.evaluate(() => {
    const parts = {
      backdrop: () => document.getElementById('overlay'),
      panel: () => document.querySelector('.panel'),
      result: () => document.getElementById('card'),
      switch: () => document.querySelector('.boards'),
      entry: () => document.querySelector('score-entry').shadowRoot.querySelector('.box'),
      board: () => document.querySelector('score-board').shadowRoot.querySelector('.box')
    }
    window.looks = []
    const frame = () => {
      const seen = Object.keys(parts).filter((name) => parts[name]().checkVisibility({ visibilityProperty: true }))
      const look = `${mode}: ${seen.join(' ') || 'nothing'}`
      if (look !== window.looks.at(-1)) window.looks.push(look)
      requestAnimationFrame(frame)
    }
    frame()
  })
  const looks = () => page.evaluate(() => window.looks)
  const expected = ['ready: nothing', 'play: nothing', 'finish: nothing', 'won: backdrop panel result switch entry board']
  await ride(38)
  await page.waitForTimeout(100)
  assert.deepEqual(await looks(), expected)
  await name('Ann')
  state.delay = 250 // and again for a player with a name, on a slow connection
  await button('Play again').click()
  await page.waitForTimeout(50)
  await ride(36)
  await page.waitForTimeout(600)
  assert.deepEqual(await looks(), [...expected, ...expected])
})

test('nothing on the win panel moves when the board changes', async (t) => {
  const { page, state, ride, name, rows, button } = await setup(t)
  await ride(38)
  await name('Ann')
  await has(rows, 'Ann')
  await page.waitForTimeout(400)
  state.delay = 200
  await film(page)
  for (const [board, shown] of [['Fastest ride', '0:38.0'], ['Coins', '1,710'], ['Fastest ride', '0:38.0']]) {
    await button(board).click()
    await has(rows, shown)
    await page.waitForTimeout(200)
  }
  const [looks, places] = await page.evaluate(() => [window.frames, [...new Set(window.frames.map(({ panel, board }) => `${panel} ${board}`))]])
  assert.equal(places.length, 1, places.join('\n'))
  assert.deepEqual(looks.filter(({ rows, said }) => !rows || /Loading/.test(said)), [])
})

for (const [width, height, phone] of [[1280, 800], [390, 844, 3], [844, 390, 3]])
  test(`the panel and its button keep still while a name is saved on a ${width}×${height} ${phone ? 'phone' : 'screen'}`, async (t) => {
    const { page, state, ride, name, entry, rows } = await setup(t, { viewport: { width, height }, phone })
    await ride(38)
    state.delay = 150
    await film(page)
    await name('Ann')
    await has(entry, 'Coins: #1 today.')
    await has(rows, 'Ann')
    await page.waitForTimeout(400)
    const places = await filmed(page, 'panel')
    assert.equal(places.length, 1, places.join('\n'))
  })

test('Enter on Play again starts another shift, not a break', async (t) => {
  const { page, ride, button, mode } = await setup(t)
  await ride(38)
  await button('Play again').focus()
  await page.keyboard.press('Enter')
  assert.equal(await mode(), 'ready')
  assert.ok(await page.locator('#overlay').isHidden())
})

for (const [width, height, phone] of [[1280, 800], [1024, 768], [844, 390, 3], [667, 375, 2], [390, 844, 3], [360, 640, 3]])
  test(`the win panel fits a ${width}×${height} ${phone ? 'phone' : 'screen'}`, async (t) => {
    const { page, db, ride, name, rows, button, state } = await setup(t, { viewport: { width, height }, phone })
    // Five rivals ahead, so the player's own row shows below the top three.
    await db.batch(Array.from({ length: 5 }, (_, i) => `rival${i}`).flatMap((id, i) => [
      db.prepare('INSERT INTO people (id, handle, fold, owner_key, created_at) VALUES (?1, ?2, ?2, ?1, 0)').bind(id, `WWWW Rival WWW ${i}`),
      ...Object.values(periodKeys(Date.now())).map((period) =>
        db.prepare("INSERT INTO bests (board_key, period, person_id, value, sort_value, achieved_at, run_id) VALUES ('shwimps-snow-taxi/coins@1', ?1, ?2, ?3, -?3, 0, ?2)").bind(period, id, 4_000 - i))
    ]))
    const fits = (what) => page.evaluate((label) => {
      const panel = document.querySelector('.panel')
      const box = panel.getBoundingClientRect()
      const room = document.getElementById('overlay').getBoundingClientRect()
      const problems = []
      if (box.top < room.top || box.bottom > room.bottom || box.left < room.left || box.right > room.right) problems.push('panel leaves its frame')
      if (panel.scrollWidth > panel.clientWidth) problems.push('panel scrolls sideways')
      const button = document.getElementById('resume').getBoundingClientRect()
      if (button.top < box.top || button.bottom > box.bottom) problems.push('the first button is out of sight')
      for (const host of document.querySelectorAll('score-board, score-entry'))
        for (const part of host.shadowRoot.querySelectorAll('*'))
          if (part.scrollWidth > part.clientWidth + 1 && getComputedStyle(part).display !== 'inline' && !part.closest('.sr')) problems.push(`${host.localName} ${part.localName} is cut off`)
      return { problems: problems.map((problem) => `${label}: ${problem}`), over: panel.scrollHeight - panel.clientHeight }
    }, what)
    await ride(38)
    await has(rows, 'Rival')
    const naming = await fits('naming')
    await name('Tuna Queen')
    await has(rows, 'Tuna Queen')
    await page.waitForTimeout(250)
    const posted = await fits('posted')
    await button('Play again').click()
    state.down = true
    await ride(38)
    const napping = await fits('napping')
    assert.deepEqual([...naming.problems, ...posted.problems, ...napping.problems], [])
    // A phone on its side is only about 300px tall there, so the scores scroll beside the result.
    if (!phone || height > width) assert.deepEqual([naming.over, posted.over, napping.over], [0, 0, 0])
    await page.keyboard.press('Enter')
    await page.keyboard.press('p')
    assert.ok(await page.locator('#ranks').isHidden())
    assert.deepEqual((await fits('paused')).problems.filter((problem) => problem.endsWith('out of sight')), [])
  })
