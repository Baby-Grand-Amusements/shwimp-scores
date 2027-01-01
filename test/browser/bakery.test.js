// Plays the built Midnight Bakery page against a local service. Build the game first, then:
//   BAKERY=../shwimps-midnight-bakery/dist/index.html npm run test:browser
import { after, before, test as every } from 'node:test'
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { cells, has, launch, openGame } from '../helpers/browser.js'
import { addRivals, assertOneLook, film, filmed, fits } from '../helpers/panel.js'

const file = process.env.BAKERY && resolve(process.env.BAKERY)
const test = (name, run) => every(name, { skip: !file && 'BAKERY is not set to a built game' }, run)
const HOME = 'https://baby-grand-amusements.github.io/shwimps-midnight-bakery/'
const PARTS = { backdrop: '#panel', paper: '.paper', result: '#card', button: '#again' }
const EVERYTHING = 'backdrop paper result button entry board'

let browser
before(async () => {
  if (file) browser = await launch()
})
after(() => browser?.close())

async function setup(t, options) {
  const opened = await openGame(t, browser, { [HOME]: file }, options)
  const { page, begin, mode, advance } = opened
  await page.waitForFunction("mode === 'ready' && document.getElementById('pause').onclick !== null")
  const game = {
    ...opened,
    paper: page.locator('.paper'),
    button: (name) => page.locator('.paper').getByRole('button', { name, exact: true }),
    // The first step, then waits until the shift has its ticket.
    open: () => begin(async () => {
      await page.keyboard.press('ArrowRight')
      assert.equal(await mode(), 'play')
    }),
    // Has the shift this many seconds old with one treat to go and 1,000 coins, then hands that treat over.
    async lastTreat(seconds) {
      await advance(seconds * 1000)
      await page.evaluate((seconds) => {
        served = levels[variant].target - 1
        score = 1000
        timer = variant ? levels[variant].seconds - seconds : seconds
        orders[0] = customer(0, 0)
        jam = yarn = null
        Object.assign(baker, { x: 104, y: 130, tray: [0], second: false })
      }, seconds)
      await page.waitForFunction("mode === 'closing' || mode === 'end'")
    },
    async shift(seconds) {
      await game.open()
      await game.lastTreat(seconds)
      await page.waitForFunction("mode === 'end'")
    }
  }
  return game
}
const saved = async (db) =>
  (await db.prepare("SELECT board_key, value FROM bests WHERE period = 'all' ORDER BY board_key").all()).results

test('each kind of shift posts its coins to its own board', async (t) => {
  const { db, page, shift, name, entry, rows, board, button, count } = await setup(t)
  await shift(50)
  await name('Tuna Queen')
  await has(entry, "You're #1 today.")
  await has(rows, 'Tuna Queen')
  assert.deepEqual(await cells(rows), [['1', 'Tuna Queen you', '1,150']]) // 1,000, a treat and 10 seconds under a minute
  assert.equal(await board.getAttribute('board'), 'cozy')
  assert.deepEqual([count('POST /v1/runs'), count('POST /v1/scores')], [1, 1])

  await button('Late rush').click()
  await shift(20)
  await has(rows, '1,250') // 15 seconds left
  assert.equal(await board.getAttribute('board'), 'rush')
  await has(board, 'Late rush')
  assert.deepEqual(await saved(db), [
    { board_key: 'shwimps-midnight-bakery/cozy@1', value: 1_150 },
    { board_key: 'shwimps-midnight-bakery/rush@1', value: 1_250 }
  ])
  assert.equal(await page.evaluate("localStorage.getItem('trayDashJamBest')"), '[1150,1250]') // the game's own bests are still kept
})

test('running out of time posts nothing and shows no scoreboard', async (t) => {
  const { page, shift, name, open, entry, board, button, count } = await setup(t)
  await shift(50)
  await name('Ann')
  await has(entry, "You're #1 today.")
  await button('Late rush').click()
  await open()
  await page.evaluate('timer = 0.05')
  await page.waitForFunction("mode === 'end'")
  assert.equal(await page.locator('#headline').innerText(), 'Midnight!')
  assert.deepEqual([await entry.isVisible(), await board.isVisible()], [false, false])
  assert.deepEqual([count('POST /v1/runs'), count('POST /v1/scores')], [2, 1])
})

test('typing R, Space or Enter in the name box does not start another shift', async (t) => {
  const { page, shift, entry, paper, mode, count } = await setup(t)
  await shift(50)
  await entry.getByRole('textbox').click()
  await page.keyboard.type('r p wasd')
  await page.keyboard.press('Enter')
  await has(entry, "You're #1 today.")
  assert.equal(await entry.getByText('Playing as').innerText(), 'Playing as r p wasd')
  assert.equal(await mode(), 'end')
  assert.ok(await paper.isVisible())
  assert.equal(count('POST /v1/runs'), 1)
})

for (const [how, act] of [
  ['a tab is clicked', async ({ board }) => board.getByRole('button', { name: 'Week' }).click()],
  ['a name is saved', async ({ page, entry }) => {
    await entry.getByRole('textbox').click()
    await page.keyboard.type('Ann')
    await page.keyboard.press('Enter')
    await entry.getByRole('textbox').waitFor({ state: 'hidden' })
  }]
])
  test(`Enter still means another shift after ${how}`, async (t) => {
    const game = await setup(t)
    await game.shift(50)
    await act(game)
    await game.page.keyboard.press('Enter')
    assert.equal(await game.mode(), 'ready')
    assert.ok(await game.paper.isHidden())
  })

test('pausing and resuming keeps one run; restarting starts another', async (t) => {
  const { page, open, lastTreat, name, entry, rows, board, button, mode, count } = await setup(t)
  await page.keyboard.press('p') // a look at the help before the first step
  await page.keyboard.press('p')
  assert.equal(count('POST /v1/runs'), 0)
  await open()
  await page.keyboard.press('p')
  assert.equal(await mode(), 'paused')
  assert.deepEqual([await entry.isVisible(), await board.isVisible()], [false, false])
  await button('Resume').click()
  await page.keyboard.press('ArrowRight')
  assert.equal(await mode(), 'play')
  assert.equal(count('POST /v1/runs'), 1)

  await page.keyboard.press('p')
  await button('Restart').click()
  await open()
  await lastTreat(40)
  await page.waitForFunction("mode === 'end'")
  await name('Ann')
  await has(rows, 'Ann')
  assert.deepEqual([count('POST /v1/runs'), count('POST /v1/scores')], [2, 1])

  await button('Play again').click()
  await open()
  await page.keyboard.press('p')
  assert.deepEqual([await entry.isVisible(), await board.isVisible()], [false, false])
  assert.equal(count('POST /v1/scores'), 1)
})

test('with the service blocked, a shift works as before, with no console errors', async (t) => {
  const { page, shift, entry, board, button, mode } = await setup(t, { down: true })
  await shift(50)
  assert.match(await page.locator('#summary').innerText(), /1150 coins.*New best!/)
  await has(entry, 'Scores are napping')
  await has(board, 'Your best: 1,150')
  await button('Play again').click()
  assert.equal(await mode(), 'ready')
  await shift(55)
  assert.match(await page.locator('#summary').innerText(), /1125 coins.*Best 1150/)
})

test('the whole panel appears at once with the scores in it, even on a slow connection', async (t) => {
  const { page, state, shift, name, entry, button } = await setup(t)
  state.delay = 250
  await film(page, PARTS)
  await shift(50)
  await page.waitForTimeout(600)
  const looks = await filmed(page, 'seen', 'places', 'rows', 'said')
  assert.equal(looks.length, 2, looks.join('\n')) // nothing, then all of it
  assert.match(looks[0], /^nothing/)
  assert.match(looks[1], new RegExp(`^${EVERYTHING} .*No scores yet`, 's'))
  await name('Ann')
  await has(entry, "You're #1 today.")
  await button('Play again').click()
  await filmed(page, 'seen')
  await shift(40)
  await page.waitForTimeout(600)
  const look = await assertOneLook(page, 'places', 'rows', 'said')
  assert.match(look, /1,200.*You're #1 today/s)
})

test('nothing on the panel moves when another period is chosen', async (t) => {
  const { page, state, shift, name, rows, board } = await setup(t)
  await shift(50)
  await name('Ann')
  await has(rows, 'Ann')
  await page.waitForTimeout(400)
  state.delay = 200
  await film(page, PARTS)
  for (const period of ['Week', 'All time', 'Today']) {
    await board.getByRole('button', { name: period }).click()
    await page.waitForTimeout(450)
  }
  assert.doesNotMatch((await assertOneLook(page, 'places', 'rows')), /Loading/)
})

for (const [width, height, phone] of [[1280, 800], [390, 844, 3], [375, 812, 3], [844, 390, 3]])
  test(`the panel keeps still while a name is saved on a ${width}×${height} ${phone ? 'phone' : 'screen'}`, async (t) => {
    const { page, state, shift, name, entry, rows } = await setup(t, { viewport: { width, height }, phone })
    await shift(50)
    state.delay = 150
    await film(page, { paper: '.paper', button: '#again', other: '#other' })
    await name('Ann')
    await has(entry, "You're #1 today.")
    await has(rows, 'Ann')
    await page.waitForTimeout(400)
    const looks = (await filmed(page, 'places')).map((look) => look.replace(/ \| board.*/, ''))
    assert.deepEqual([...new Set(looks)].length, 1, looks.join('\n'))
  })

for (const [width, height, phone] of [[1920, 1080], [1280, 800], [1024, 768], [932, 430, 3], [844, 390, 3], [667, 375, 2], [568, 320, 2], [430, 932, 3], [390, 844, 3], [360, 640, 3], [320, 568, 2]])
  test(`the panel fits a ${width}×${height} ${phone ? 'phone' : 'screen'}`, async (t) => {
    const { page, db, shift, name, rows, button, state } = await setup(t, { viewport: { width, height }, phone })
    await addRivals(db, 'shwimps-midnight-bakery/cozy@1', 2_800)
    const look = (label) => fits(page, label, { panel: '.paper', room: '#panel', button: '#again' })
    await shift(50)
    await has(rows, 'Rival')
    const naming = await look('naming')
    await name('Tuna Queen')
    await has(rows, 'Tuna Queen')
    await page.waitForTimeout(250)
    const posted = await look('posted')
    await button('Play again').click()
    state.down = true
    await shift(50)
    const napping = await look('napping')
    assert.deepEqual([...naming.problems, ...posted.problems, ...napping.problems], [])
    // On anything smaller than a tablet the scores may scroll, but never the result.
    if (!phone) assert.deepEqual([naming.over, posted.over, napping.over], [0, 0, 0])
    await button('Play again').click()
    await page.keyboard.press('p')
    assert.ok(await page.locator('#ranks').isHidden())
    // The help is a little taller than some phones, as it was before there were scores.
    assert.deepEqual((await look('paused')).problems.filter((problem) => !problem.endsWith('leaves its frame')), [])
  })
