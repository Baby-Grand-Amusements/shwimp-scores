// Plays the built Pulse Drive page against a local service. Build the game first, then:
//   PULSE=../pulse-drive/dist/index.html npm run test:browser
import { after, before, test as every } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { cells, has, launch, openGame } from '../helpers/browser.js'
import { addRivals, assertOneLook, film, filmed, fits } from '../helpers/panel.js'

const built = process.env.PULSE && resolve(process.env.PULSE)
const test = (name, run) => every(name, { skip: !built && 'PULSE is not set to a built game' }, run)
const HOME = 'https://baby-grand-amusements.github.io/pulse-drive/'
const PARTS = { panel: '#panel', result: '#card', button: '#accept' }
const EVERYTHING = 'panel result button entry board'

let browser, folder, file
before(async () => {
  if (!built) return
  // The game keeps everything to itself, so the copy played here can be reached from outside.
  const page = readFileSync(built, 'utf8')
  const open = page.replace(/\}\)\(\);\n<\/script>/, () => 'window.inside = (code) => eval(code);\n})();\n</script>')
  assert.notEqual(open, page)
  folder = mkdtempSync(join(tmpdir(), 'pulse-'))
  file = join(folder, 'index.html')
  writeFileSync(file, open)
  browser = await launch()
})
after(async () => {
  await browser?.close()
  if (folder) rmSync(folder, { recursive: true })
})

async function setup(t, options) {
  const opened = await openGame(t, browser, { [HOME]: file }, options)
  const { page, begin, advance } = opened
  await page.waitForFunction(() => typeof window.inside === 'function' && document.body.dataset.mode === 'title')
  const inside = (code) => page.evaluate((code) => window.inside(`${code}; undefined`), code)
  const mode = (name) => page.waitForFunction((name) => document.body.dataset.mode === name, name)
  const game = {
    ...opened, inside, mode,
    panel: page.locator('#panel'),
    button: (name) => page.locator('#panel').getByRole('button', { name, exact: true }),
    fly: () => begin(async () => {
      await page.keyboard.press('Enter')
      await mode('play')
    }),
    // Loses the last life after this long, with this score.
    async crash(score, seconds = 600) {
      await advance(seconds * 1000)
      await inside(`Object.assign(game, { score: ${score}, wave: 14, kills: 612, bestStreak: 88, build: { wings: 2, tempo: 1, chain: 3 } });
        enemies.length = 0; Object.assign(player, { hp: 1, immune: 0, shield: 0, guard: 0, ward: 0 }); hurt()`)
      await mode('over')
      await page.waitForFunction(() => getComputedStyle(document.getElementById('panel')).visibility === 'visible')
    },
    async run(score) {
      await game.fly()
      await game.crash(score)
    }
  }
  return game
}
const saved = async (db) =>
  (await db.prepare("SELECT board_key, value FROM bests WHERE period = 'all' ORDER BY board_key").all()).results

test('a lost ship posts the score, and the scoreboard shows it', async (t) => {
  const { db, page, run, name, entry, rows, count } = await setup(t)
  await run(1_234_567)
  await name('Tuna Queen')
  await has(entry, "You're #1 today.")
  await has(rows, 'Tuna Queen')
  assert.deepEqual(await cells(rows), [['1', 'Tuna Queen you', '1,234,567']])
  assert.deepEqual([count('POST /v1/runs'), count('POST /v1/scores')], [1, 1])
  assert.deepEqual(await saved(db), [{ board_key: 'pulse-drive/score@1', value: 1_234_567 }])
  assert.equal(await page.evaluate("localStorage.getItem('pulse.drive.best')"), '1234567') // the game's own best is still kept
  assert.equal(await page.locator('#total').innerText(), '1234567')
})

test('points scored in the very moment the ship is lost still count', async (t) => {
  const { db, page, fly, mode, advance, name, rows, inside } = await setup(t)
  await fly()
  await advance(60_000)
  // Enemies move before shots do, so a shot can still land after the hit that ends the run.
  await inside(`game.score = 1000; enemies.length = 0; Object.assign(player, { hp: 1, immune: 0, shield: 0, guard: 0, ward: 0 });
    let done = false; projectiles = (dt) => { if (game.finished && !done) { done = true; game.score += 65 } };
    spawn(1, player.x, player.y)`)
  await mode('over')
  await name('Ann')
  await has(rows, 'Ann')
  const shown = Number(await page.locator('#total').innerText())
  assert.equal(shown, 1_065)
  assert.deepEqual(await saved(db), [{ board_key: 'pulse-drive/score@1', value: shown }])
})

test('leaving through the menu counts like it does for the high score, once', async (t) => {
  const { db, page, run, fly, inside, mode, advance, name, rows, count, button } = await setup(t)
  await run(5_000)
  await name('Ann')
  await has(rows, 'Ann')
  await button('Main menu').click()
  await mode('title')
  assert.equal(count('POST /v1/scores'), 1)
  await fly()
  await advance(60_000)
  await inside('game.score = 9000')
  await page.keyboard.press('Escape')
  await button('Main menu').click()
  await mode('title')
  await page.waitForFunction(() => document.getElementById('best').textContent === '009000')
  await page.waitForTimeout(300)
  assert.deepEqual([count('POST /v1/runs'), count('POST /v1/scores')], [2, 2])
  assert.deepEqual(await saved(db), [{ board_key: 'pulse-drive/score@1', value: 9_000 }])
})

test('boss practice never posts, and shows no scoreboard', async (t) => {
  const { page, run, name, rows, inside, crash, entry, board, button, count } = await setup(t)
  await run(5_000)
  await name('Ann')
  await has(rows, 'Ann')
  await button('Main menu').click()
  await inside('practiceBoss(1)')
  await crash(99_999)
  assert.match(await page.locator('#kicker').innerText(), /practice/i)
  assert.deepEqual([await entry.isVisible(), await board.isVisible()], [false, false])
  await button('Rematch').click()
  await page.keyboard.press('Escape')
  await button('Main menu').click()
  await page.waitForTimeout(200)
  assert.deepEqual([count('POST /v1/runs'), count('POST /v1/scores')], [1, 1])
})

test('Escape leaves the name box, and only then the panel', async (t) => {
  const { page, run, entry, panel, mode, inside } = await setup(t)
  await run(5_000)
  await entry.getByRole('textbox').click()
  await page.keyboard.type('Ann')
  await page.keyboard.press('Escape')
  await page.waitForTimeout(200)
  assert.ok(await panel.isVisible())
  assert.equal(await entry.getByRole('textbox').inputValue(), 'Ann')
  await inside("if (mode !== 'over') throw Error(mode)")
  await page.keyboard.press('Escape')
  await mode('title')
  assert.ok(await panel.isHidden())
})

test('typing P, M, E or Space in the name box does nothing in the game', async (t) => {
  const { page, run, entry, panel, inside, count } = await setup(t)
  await run(5_000)
  await entry.getByRole('textbox').click()
  await page.keyboard.type('me p wasd')
  await page.keyboard.press('Enter')
  await has(entry, "You're #1 today.")
  assert.equal(await entry.getByText('Playing as').innerText(), 'Playing as me p wasd')
  assert.ok(await panel.isVisible())
  assert.ok(await page.locator('#recipeBook').isHidden())
  await inside("if (muted) throw Error('muted')")
  assert.equal(count('POST /v1/runs'), 1)
})

for (const [how, act] of [
  ['the panel itself is clicked', async ({ page }) => page.locator('#panel').click({ position: { x: 8, y: 200 } })],
  ['Escape in the name box', async ({ page, entry }) => {
    await entry.getByRole('textbox').click()
    await page.keyboard.press('Escape')
  }],
  ['a tab is clicked', async ({ board }) => board.getByRole('button', { name: 'Week' }).click()],
  ['a name is saved', async ({ page, entry }) => {
    await entry.getByRole('textbox').click()
    await page.keyboard.type('Ann')
    await page.keyboard.press('Enter')
    await entry.getByRole('textbox').waitFor({ state: 'hidden' })
  }]
])
  test(`Enter still means another run after ${how}`, async (t) => {
    const game = await setup(t)
    await game.run(5_000)
    await act(game)
    assert.ok(await game.panel.isVisible())
    await game.page.keyboard.press('Enter')
    await game.mode('play')
    assert.ok(await game.panel.isHidden())
  })

test('pausing and resuming keeps one run, and a paused game shows no scoreboard', async (t) => {
  const { page, fly, crash, name, entry, rows, board, button, count } = await setup(t)
  await fly()
  await page.keyboard.press('Escape')
  await page.locator('#panel[open]').waitFor()
  assert.equal(await page.locator('#heading').innerText(), 'PAUSED')
  assert.deepEqual([await entry.isVisible(), await board.isVisible()], [false, false])
  await button('Resume').click()
  await crash(5_000)
  await name('Ann')
  await has(rows, 'Ann')
  assert.deepEqual([count('POST /v1/runs'), count('POST /v1/scores')], [1, 1])
  await button('Play again').click()
  await page.keyboard.press('Escape')
  await page.locator('#panel[open]').waitFor()
  assert.deepEqual([await entry.isVisible(), await board.isVisible()], [false, false])
})

test('with the service blocked, a run works as before, with no console errors', async (t) => {
  const { page, run, crash, entry, board, button, mode } = await setup(t, { down: true })
  await run(5_000)
  assert.equal(await page.locator('#kicker').innerText(), 'NEW HIGH SCORE')
  await has(entry, 'Scores are napping')
  await has(board, 'Your best: 5,000')
  await button('Play again').click()
  await mode('play')
  await crash(4_000)
  assert.equal(await page.locator('#kicker').innerText(), 'PULSE DRIVE')
  await has(board, 'Your best: 5,000')
})

test('the whole panel appears at once with the scores in it, even on a slow connection', async (t) => {
  const { page, state, run, name, entry, button, mode, crash } = await setup(t)
  state.delay = 250
  await film(page, PARTS)
  await run(5_000)
  await page.waitForTimeout(600)
  const looks = await filmed(page, 'seen', 'places', 'rows', 'said')
  assert.equal(looks.length, 2, looks.join('\n')) // nothing, then all of it
  assert.match(looks[0], /^nothing/)
  assert.match(looks[1], new RegExp(`^${EVERYTHING} .*No scores yet`, 's'))
  await name('Ann')
  await has(entry, "You're #1 today.")
  await button('Play again').click()
  await mode('play')
  await page.mouse.move(5, 5) // the button grows under the pointer
  await page.waitForTimeout(600)
  await filmed(page, 'seen')
  await crash(6_000)
  await page.waitForTimeout(600)
  assert.match(await assertOneLook(page, 'places', 'rows', 'said'), /6,000.*You're #1 today/s)
})

test('nothing on the panel moves when another period is chosen', async (t) => {
  const { page, state, run, name, rows, board } = await setup(t)
  await run(5_000)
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
  test(`the panel keeps still while a name is saved on a ${width}×${height} ${phone ? 'phone' : 'screen'}`, async (t) => {
    const { page, state, run, name, entry, rows } = await setup(t, { viewport: { width, height }, phone })
    await run(5_000)
    state.delay = 150
    await film(page, { ...PARTS, other: '#home' })
    await name('Ann')
    await has(entry, "You're #1 today.")
    await has(rows, 'Ann')
    await page.waitForTimeout(400)
    const looks = new Set((await filmed(page, 'places')).map((look) => look.replace(/ \| board.*/, '')))
    assert.equal(looks.size, 1, [...looks].join('\n'))
  })

for (const [width, height, phone] of [[1920, 1080], [1280, 800], [1280, 640], [1024, 768], [768, 1024, 2], [932, 430, 3], [844, 390, 3], [667, 375, 2], [568, 320, 2], [430, 932, 3], [390, 844, 3], [360, 640, 3], [320, 568, 2]])
  test(`the panel fits a ${width}×${height} ${phone ? 'phone' : 'screen'}`, async (t) => {
    const { page, db, run, name, rows, button, state, mode, fly } = await setup(t, { viewport: { width, height }, phone })
    await addRivals(db, 'pulse-drive/score@1', 987_654_321)
    // The smallest phones have to scroll down to the scoreboard, which waits until then.
    const see = async (text) => {
      await page.locator('score-board').evaluate((board) => board.scrollIntoView())
      await has(rows, text)
      await page.evaluate(() => document.getElementById('panel').scrollTo(0, 0))
    }
    const look = (label) => fits(page, label, { panel: '#panel', button: '#accept' })
    const again = async (score) => {
      await button('Main menu').click()
      await mode('title')
      await run(score)
    }
    await run(12_345_678)
    await see('Rival')
    const naming = await look('naming')
    await name('Tuna Queen')
    await see('Tuna Queen')
    await page.waitForTimeout(250)
    const posted = await look('posted')
    state.down = true
    await again(12_345_678)
    const napping = await look('napping')
    assert.deepEqual([...naming.problems, ...posted.problems, ...napping.problems], [])
    if (!phone) assert.deepEqual([naming.over, posted.over, napping.over], [0, 0, 0])
    await button('Main menu').click()
    await mode('title')
    await fly()
    await page.keyboard.press('Escape')
    await page.locator('#panel[open]').waitFor()
    assert.ok(await page.locator('#ranks').isHidden())
    assert.deepEqual((await look('paused')).problems, [])
  })
