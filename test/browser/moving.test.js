// Plays the built Moving Company page against a local service. Build the game first, then:
//   MOVING=../shwimps-moving-company/dist/index.html npm run test:browser
import { after, before, test as every } from 'node:test'
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { cells, has, launch, openGame } from '../helpers/browser.js'
import { addRivals, assertOneLook, film, filmed, fits } from '../helpers/panel.js'

const file = process.env.MOVING && resolve(process.env.MOVING)
const test = (name, run) => every(name, { skip: !file && 'MOVING is not set to a built game' }, run)
const HOME = 'https://baby-grand-amusements.github.io/shwimps-moving-company/'
const PARTS = { backdrop: '#overlay', paper: '#paper', result: '#card', button: '[data-act=next]' }
const EVERYTHING = 'backdrop paper result button entry board'

let browser
before(async () => {
  if (file) browser = await launch()
})
after(() => browser?.close())

async function setup(t, options) {
  const opened = await openGame(t, browser, { [HOME]: file }, options)
  const { page, begin, mode, advance } = opened
  await page.waitForFunction("mode === 'ready'")
  const game = {
    ...opened,
    paper: page.locator('#paper'),
    button: (name) => page.locator('#paper').getByRole('button', { name, exact: true }),
    // The first step, then waits until the job has its ticket.
    open: () => begin(async () => {
      await page.keyboard.press('KeyD')
      assert.equal(await mode(), 'play')
    }),
    // Has everything on the truck after this many seconds, with this much broken.
    async load(seconds, broken = 0) {
      await advance(seconds * 1000)
      await page.evaluate(([seconds, broken]) => {
        elapsed = seconds
        damage = broken
        for (const piece of things.filter((o) => o.order && !o.done)) load(piece)
      }, [seconds, broken])
      await page.waitForFunction(() => document.getElementById('paper').checkVisibility({ visibilityProperty: true }))
    },
    async job(seconds, broken) {
      await game.open()
      await game.load(seconds, broken)
    }
  }
  return game
}
const saved = async (db) =>
  (await db.prepare("SELECT board_key, value FROM bests WHERE period = 'all' ORDER BY board_key").all()).results

test('each job posts its invoice to its own board', async (t) => {
  const { db, page, job, name, entry, rows, board, button, count } = await setup(t)
  await job(50)
  await name('Tuna Queen')
  await has(entry, "You're #1 today.")
  await has(rows, 'Tuna Queen')
  assert.deepEqual(await cells(rows), [['1', 'Tuna Queen you', '$670']]) // 500 in fees, 125 for care, 15 seconds under par
  await has(board, 'Biscuit’s Bungalow')
  assert.deepEqual([count('POST /v1/runs'), count('POST /v1/scores')], [1, 1])

  await button('Next job').click()
  await job(120, 60)
  await has(board, 'Mochi’s Seaside Loft')
  await has(rows, '$795')
  assert.deepEqual(await saved(db), [
    { board_key: 'shwimps-moving-company/bungalow@1', value: 670 },
    { board_key: 'shwimps-moving-company/loft@1', value: 795 }
  ])
  assert.equal(await page.evaluate("JSON.parse(localStorage.getItem('movingCo1')).records.c1.total"), 795) // the game's own bests are still kept
})

test('a job that lost money is on the board too', async (t) => {
  const { job, name, entry, rows } = await setup(t)
  await job(300, 745)
  await name('Ann')
  await has(entry, "You're #1 today.")
  await has(rows, 'Ann')
  assert.deepEqual(await cells(rows), [['1', 'Ann you', '−$245']])
})

test('Demolition Day posts nothing and shows no scoreboard', async (t) => {
  const { page, job, name, rows, entry, board, count } = await setup(t)
  await job(50)
  await name('Ann')
  await has(rows, 'Ann')
  await page.evaluate('start(0, true)')
  await page.keyboard.press('KeyD')
  await page.evaluate('elapsed = 89.95')
  await page.waitForFunction("mode === 'finish'")
  await page.locator('#paper').getByText('Damage report').waitFor()
  assert.deepEqual([await entry.isVisible(), await board.isVisible()], [false, false])
  assert.deepEqual([count('POST /v1/runs'), count('POST /v1/scores')], [1, 1])
})

test('looking at the jobs and coming back keeps the scoreboard', async (t) => {
  const { page, job, name, rows, entry, board, button, count } = await setup(t)
  await job(50)
  await name('Ann')
  await has(rows, 'Ann')
  await button('Jobs').click()
  assert.deepEqual([await entry.isVisible(), await board.isVisible()], [false, false])
  await film(page, PARTS)
  await button('Back').click()
  await has(rows, 'Ann')
  await page.waitForTimeout(300)
  const looks = (await filmed(page, 'places', 'rows', 'said')).filter((look) => !look.includes('board 0,0,0,0'))
  assert.equal(looks.length, 1, looks.join('\n')) // back all at once
  assert.match(looks[0], /Ann.*\$670/s)
  assert.equal(count('POST /v1/scores'), 1)
})

test('typing R, P or Space in the name box does nothing in the game, not even to its sound', async (t) => {
  const { page, job, entry, paper, mode, count } = await setup(t)
  await job(50)
  await entry.getByRole('textbox').click()
  await page.keyboard.type('r p wasd')
  await page.keyboard.press('Enter')
  await has(entry, "You're #1 today.")
  assert.equal(await entry.getByText('Playing as').innerText(), 'Playing as r p wasd')
  assert.equal(await mode(), 'finish')
  assert.ok(await paper.isVisible())
  assert.deepEqual(await page.evaluate('[musicVol, sfxVol]'), [0.32, 0.55])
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
  test(`Enter still means the next job after ${how}`, async (t) => {
    const game = await setup(t)
    await game.job(50)
    await act(game)
    await game.page.keyboard.press('Enter')
    assert.deepEqual([await game.mode(), await game.page.evaluate('stage')], ['ready', 1])
    assert.ok(await game.paper.isHidden())
  })

test('Enter leaves an enlarged photo alone', async (t) => {
  const { page, job, mode } = await setup(t)
  await job(50)
  await page.locator('[data-act=before]').click()
  assert.ok(await page.locator('#zoom').isVisible())
  await page.keyboard.press('Enter')
  assert.equal(await mode(), 'finish')
  await page.locator('#zoom').click()
  await page.keyboard.press('Enter')
  assert.equal(await mode(), 'ready')
})

test('a network that swallows every request holds the invoice up no longer than one that refuses', async (t) => {
  const { page, state, load } = await setup(t)
  state.delay = 9_500 // the library gives up after 8 seconds
  await page.keyboard.press('KeyD')
  await page.waitForTimeout(8_500)
  const began = Date.now()
  await load(50)
  assert.ok(Date.now() - began < 500, `${Date.now() - began} ms`)
})

test('an invoice always opens, even for a job that never started', async (t) => {
  const { page, paper } = await setup(t)
  await page.evaluate(() => { for (const piece of things.filter((o) => o.order && !o.done)) load(piece) })
  await paper.waitFor({ timeout: 2_000 })
})

test('pausing and resuming keeps one run; restarting starts another', async (t) => {
  const { page, open, load, name, entry, rows, board, button, mode, count } = await setup(t)
  await page.keyboard.press('p') // a look at the manual before the first step
  await page.keyboard.press('p')
  assert.equal(count('POST /v1/runs'), 0)
  await open()
  await page.keyboard.press('p')
  assert.equal(await mode(), 'pause')
  assert.deepEqual([await entry.isVisible(), await board.isVisible()], [false, false])
  await button('Resume').click()
  await page.keyboard.press('KeyD')
  assert.equal(count('POST /v1/runs'), 1)

  await page.keyboard.press('p')
  await button('Restart').click()
  await open()
  await load(50)
  await name('Ann')
  await has(rows, 'Ann')
  assert.deepEqual([count('POST /v1/runs'), count('POST /v1/scores')], [2, 1])

  await button('Replay').click()
  await open()
  await page.keyboard.press('p')
  assert.deepEqual([await entry.isVisible(), await board.isVisible()], [false, false])
  assert.equal(count('POST /v1/scores'), 1)
})

test('with the service blocked, a job works as before, with no wait and no console errors', async (t) => {
  const { page, open, load, entry, board, button, mode } = await setup(t, { down: true })
  await open()
  await page.evaluate(() => {
    const paper = document.getElementById('paper')
    const wait = () => (mode === 'finish' ? (window.since ??= performance.now(), paper.checkVisibility({ visibilityProperty: true }) ? (window.took = performance.now() - window.since) : requestAnimationFrame(wait)) : requestAnimationFrame(wait))
    wait()
  })
  await load(50)
  const took = await page.waitForFunction(() => window.took).then((value) => value.jsonValue())
  assert.ok(took < 200, `${took} ms`)
  assert.match(await page.locator('#card').innerText(), /Personal best!\s+\$670/)
  await has(entry, 'Scores are napping')
  await has(board, 'Your best: $670')
  await button('Replay').click()
  assert.equal(await mode(), 'ready')
})

test('the invoice waits for the scoreboard and appears with it, but not for long', async (t) => {
  const { page, state, job, name, entry, button } = await setup(t)
  state.delay = 150
  await film(page, PARTS)
  await job(50)
  await page.waitForTimeout(600)
  const looks = await filmed(page, 'seen', 'places', 'rows', 'said')
  assert.equal(looks.length, 2, looks.join('\n')) // nothing, then all of it
  assert.match(looks[0], /^nothing/)
  assert.match(looks[1], new RegExp(`^${EVERYTHING} .*No scores yet`, 's'))
  await name('Ann')
  await has(entry, "You're #1 today.")
  await button('Replay').click()
  await page.waitForTimeout(100)
  await filmed(page, 'seen')
  await job(40)
  await page.waitForTimeout(600)
  assert.match(await assertOneLook(page, 'places', 'rows', 'said'), /\$700.*You're #1 today/s)

  await button('Replay').click()
  await page.keyboard.press('KeyD')
  await page.waitForTimeout(300)
  state.delay = 3_000
  const began = Date.now()
  await page.evaluate(() => { for (const piece of things.filter((o) => o.order && !o.done)) load(piece) })
  await page.locator('#paper').waitFor({ timeout: 2_000 })
  assert.ok(Date.now() - began < 1_300, `${Date.now() - began} ms`)
})

test('no button has the focus while the invoice is still on its way', async (t) => {
  const { page, state, open, advance } = await setup(t)
  await open()
  state.delay = 400
  await advance(50_000)
  // Seen before the next frame: a key can land even then.
  const focused = await page.evaluate(() => new Promise((done) => {
    const overlay = document.getElementById('overlay')
    new MutationObserver(() => overlay.classList.contains('later') && done(document.activeElement.localName)).observe(overlay, { attributes: true })
    for (const piece of things.filter((o) => o.order && !o.done)) load(piece)
  }))
  assert.equal(focused, 'body')
  await page.locator('#paper').waitFor()
  await page.waitForFunction("document.activeElement === document.querySelector('#card button')")
})

test('starting over while the invoice is still on its way leaves it closed', async (t) => {
  const { page, state, open, mode, paper } = await setup(t)
  await open()
  state.delay = 500
  await page.evaluate(() => { for (const piece of things.filter((o) => o.order && !o.done)) load(piece) })
  assert.equal(await mode(), 'finish')
  await page.keyboard.press('r')
  await page.keyboard.press('p')
  assert.equal(await mode(), 'pause')
  assert.ok(await paper.isVisible()) // the pause panel doesn't wait for the scoreboard
  await page.keyboard.press('p')
  await page.waitForTimeout(1_200)
  assert.equal(await mode(), 'ready')
  assert.ok(await paper.isHidden())
})

test('nothing on the invoice moves when another period is chosen', async (t) => {
  const { page, state, job, name, rows, board } = await setup(t)
  await job(50)
  await name('Ann')
  await has(rows, 'Ann')
  await page.waitForTimeout(400)
  state.delay = 200
  await film(page, PARTS)
  for (const period of ['Week', 'All time', 'Today']) {
    await board.getByRole('button', { name: period }).click()
    await page.waitForTimeout(450)
  }
  assert.doesNotMatch(await assertOneLook(page, 'places', 'rows'), /Loading/)
})

for (const [width, height, phone] of [[1280, 800], [390, 844, 3], [375, 812, 3], [844, 390, 3]])
  test(`the invoice keeps still while a name is saved on a ${width}×${height} ${phone ? 'phone' : 'screen'}`, async (t) => {
    const { page, state, job, name, entry, rows } = await setup(t, { viewport: { width, height }, phone })
    await job(50)
    state.delay = 150
    await film(page, { ...PARTS, other: '[data-act=choose]' })
    await name('Ann')
    await has(entry, "You're #1 today.")
    await has(rows, 'Ann')
    await page.waitForTimeout(400)
    const looks = new Set((await filmed(page, 'places')).map((look) => look.replace(/ \| board.*/, '')))
    assert.equal(looks.size, 1, [...looks].join('\n'))
  })

for (const [width, height, phone] of [[1920, 1080], [1280, 800], [1024, 768], [768, 1024, 2], [932, 430, 3], [844, 390, 3], [667, 375, 2], [568, 320, 2], [430, 932, 3], [390, 844, 3], [360, 640, 3], [320, 568, 2]])
  test(`the invoice fits a ${width}×${height} ${phone ? 'phone' : 'screen'}`, async (t) => {
    const { page, db, job, name, rows, button, state } = await setup(t, { viewport: { width, height }, phone })
    await addRivals(db, 'shwimps-moving-company/bungalow@1', 820)
    // The smallest phones have to scroll down to the scoreboard, which waits until then.
    const see = async (text) => {
      await page.locator('score-board').evaluate((board) => board.scrollIntoView())
      await has(rows, text)
      await page.evaluate(() => document.getElementById('paper').scrollTo(0, 0))
    }
    const look = (label) => fits(page, label, { panel: '#paper', room: '#overlay', button: '.tools button' })
    await job(300, 745)
    await see('Rival')
    const naming = await look('naming')
    await name('Tuna Queen')
    await see('Tuna Queen')
    await page.waitForTimeout(250)
    const posted = await look('posted')
    await button('Replay').click()
    state.down = true
    await job(300, 745)
    const napping = await look('napping')
    assert.deepEqual([...naming.problems, ...posted.problems, ...napping.problems], [])
    if (!phone) assert.deepEqual([naming.over, posted.over, napping.over], [0, 0, 0])
    await button('Replay').click()
    await page.keyboard.press('p')
    assert.ok(await page.locator('#ranks').isHidden())
    assert.deepEqual((await look('paused')).problems, [])
  })
