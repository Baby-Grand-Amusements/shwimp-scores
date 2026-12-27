import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, copyFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { launch, openDemo, serveDemo } from '../helpers/browser.js'

let browser
let demo
before(async () => {
  ;[browser, demo] = await Promise.all([launch(), serveDemo()])
})
after(() => Promise.all([browser?.close(), demo?.close()]))

const setup = async (t, options) => {
  const context = await openDemo(t, browser, demo.url, options)
  t.after(() => assert.deepEqual(context.state.errors, []))
  const { page } = context
  const entry = page.locator('score-entry')
  const board = page.locator('score-board')
  return {
    ...context,
    entry,
    board,
    input: entry.getByRole('textbox'),
    button: (name) => entry.getByRole('button', { name, exact: true }),
    status: entry.getByRole('status').first(),
    rows: board.locator('tbody tr'),
    async name(handle) {
      await entry.getByRole('textbox').fill(handle)
      await entry.getByRole('button', { name: 'Save', exact: true }).click()
      await entry.getByRole('textbox').waitFor({ state: 'hidden' })
    }
  }
}

const has = (locator, text) => locator.filter({ hasText: text }).first().waitFor({ timeout: 5_000 })
const cells = (rows) => rows.evaluateAll((all) => all.map((row) => [...row.cells].map((cell) => cell.innerText.trim())))

// Records whatever reaches the page the way most of the games listen for input.
const listen = (page) =>
  page.evaluate(() => {
    window.heard = []
    for (const type of ['keydown', 'keyup', 'keypress', 'pointerdown', 'mousedown', 'touchstart', 'click'])
      for (const target of [window, document]) target.addEventListener(type, (event) => window.heard.push(`${type} ${event.key ?? ''}`))
  })
const heard = (page) => page.evaluate(() => window.heard)

test('keys typed in the handle box never reach window: r, w, Space, Enter, Escape, arrows', async (t) => {
  const { page, play, input, status } = await setup(t)
  await play({ points: 500 })
  await input.click()
  await listen(page)
  for (const key of ['r', 'w', 'Space', 'Escape', 'ArrowLeft', 'ArrowUp', 'p', 'Enter']) await page.keyboard.press(key)
  await has(status, "You're #1 today")
  assert.deepEqual(await heard(page), [])
})

test('holding Enter to save does not leak repeats once the form closes', async (t) => {
  const { page, play, input, status } = await setup(t)
  await play({ points: 500 })
  await input.fill('Ann')
  await listen(page)
  await page.keyboard.down('Enter')
  await has(status, "You're #1 today")
  await page.keyboard.down('Enter') // the browser repeats a held key
  await page.keyboard.up('Enter')
  await input.waitFor({ state: 'hidden' })
  assert.deepEqual(await heard(page), [])
})

test('holding Enter on any link in the form does not leak repeats or act twice', async (t) => {
  const { page, play, name, input, button, entry, state } = await setup(t)
  await play({ points: 500 })
  await listen(page)
  const hold = async (label) => {
    await button(label).focus()
    await page.keyboard.down('Enter')
    await page.waitForTimeout(150) // long enough for the focus to move if the button is hidden too soon
    await page.keyboard.down('Enter')
    await page.waitForTimeout(150)
    await page.keyboard.up('Enter')
  }
  await hold('Skip')
  await input.waitFor({ state: 'hidden' })
  assert.deepEqual(await heard(page), [], 'Skip')

  await play({ points: 600 })
  await name('Ann')
  await page.evaluate(() => { window.heard = [] })
  await hold('Someone else playing?')
  await input.waitFor()
  assert.equal(await entry.locator('#problem').innerText(), '') // the empty form was not sent
  await hold('Cancel')
  await has(entry, 'Playing as Ann')
  await hold('Change name')
  await hold('Remove my scores')
  await hold('Keep them')
  await has(entry, 'Playing as Ann')
  await hold('Change name')
  await hold('Remove my scores')
  await hold('Remove')
  await has(entry, 'Your scores are removed.')
  assert.deepEqual(await heard(page), [])
  assert.equal(state.requests.filter((request) => request === 'DELETE /v1/player').length, 1)
})

test('tapping the form does not count as tapping the game', async (t) => {
  const { page, play, input, button } = await setup(t)
  await play({ points: 500 })
  await listen(page)
  await input.click()
  await button('Skip').click()
  assert.deepEqual(await heard(page), [])
})

test('Enter on a button inside the form presses it and nothing else', async (t) => {
  const { page, play, input, button, state } = await setup(t)
  await play({ points: 500 })
  await input.fill('Ann')
  await listen(page)
  await button('Skip').focus()
  await page.keyboard.press('Enter')
  await input.waitFor({ state: 'hidden' })
  assert.deepEqual(await heard(page), [])
  assert.ok(!state.requests.includes('PUT /v1/player'))
})

test("finish a run, choose a handle, see \"You're #1 today\", and the board marks your row", async (t) => {
  const { play, name, status, rows, rival } = await setup(t)
  await rival('Zed', 300)
  await play({ points: 500 })
  await name('Ann')
  await has(status, "You're #1 today")
  await has(rows, 'Ann')
  assert.deepEqual(await cells(rows), [['1', 'Ann you', '500'], ['2', 'Zed', '300']])
  assert.equal(await rows.nth(0).getAttribute('part'), 'row me')
  assert.equal(await rows.nth(1).getAttribute('part'), 'row')
})

test('a run on two boards names each of them', async (t) => {
  const { play, name, status } = await setup(t)
  await play({ points: 500, time: 3_000 })
  await name('Ann')
  await has(status, 'Points: #1 today')
  await has(status, 'Fastest lap: #1 today')
})

test('your row shows below the top rows when you are outside them', async (t) => {
  const { page, play, name, rows, rival } = await setup(t)
  for (let i = 1; i <= 4; i++) await rival(`Cat ${'abcd'[i - 1]}`, 1_000 - i)
  await page.locator('score-board').evaluate((element) => element.setAttribute('rows', '3'))
  await play({ points: 500 })
  await name('Ann')
  await has(rows, 'Ann')
  assert.deepEqual(await cells(rows), [
    ['1', 'Cat a', '999'], ['2', 'Cat b', '998'], ['3', 'Cat c', '997'], ['5', 'Ann you', '500']
  ])
})

test('two visible rows with the same handle get tags; a single one doesn’t', async (t) => {
  const { play, name, rows, rival } = await setup(t)
  await rival('Ann', 900)
  await rival('Zed', 800)
  await play({ points: 500 })
  await name('ann')
  await has(rows, 'you')
  const names = (await cells(rows)).map(([, handle]) => handle)
  assert.match(names[0], /^Ann #[0-9A-F]{3}$/)
  assert.equal(names[1], 'Zed')
  assert.match(names[2], /^ann #[0-9A-F]{3} you$/)
})

test('a refused handle shows “Try a different name.” and keeps the text', async (t) => {
  const { play, input, button, entry } = await setup(t)
  await play({ points: 500 })
  await input.fill('big shit')
  await button('Save').click()
  await has(entry.getByRole('status'), 'Try a different name.')
  assert.equal(await input.inputValue(), 'big shit')
  assert.ok(await input.isVisible())
})

test('a name with letters the board can’t show says which ones it can', async (t) => {
  const { play, input, button, entry, state } = await setup(t)
  await play({ points: 500 })
  for (const name of ['José', 'x', '12345']) {
    await input.fill(name)
    await button('Save').click()
    await has(entry.getByRole('status'), 'Use 2 to 16 letters from A to Z. Spaces, - and _ are fine, and up to 6 numbers.')
    assert.equal(await input.inputValue(), name)
  }
  assert.ok(!state.requests.includes('PUT /v1/player'))
})

test('double-clicking Save sends one request', async (t) => {
  const { play, input, button, status, state } = await setup(t)
  await play({ points: 500 })
  await input.fill('Ann')
  await button('Save').dblclick()
  await has(status, "You're #1 today")
  const count = (line) => state.requests.filter((request) => request === line).length
  assert.deepEqual([count('PUT /v1/player'), count('POST /v1/scores')], [1, 1])
})

test('Skip keeps the score on this device and hides the form', async (t) => {
  const { page, play, input, button, status, state } = await setup(t)
  await play({ points: 500 })
  await button('Skip').click()
  await input.waitFor({ state: 'hidden' })
  await has(status, 'this device')
  assert.equal(await page.evaluate(() => window.ShwimpScores.create({ game: 'demo' }).best('points')), 500)
  assert.ok(!state.requests.includes('POST /v1/scores'))
})

test('Someone else playing? claims a waiting run and leaves the first player’s rows alone', async (t) => {
  const { play, name, button, rows, status, input, state } = await setup(t)
  await play({ points: 500 })
  await name('Ann')
  await has(rows, 'Ann')
  state.fail = '/v1/scores'
  assert.equal((await play({ points: 900 })).status, 'local')
  state.fail = null
  await button('Someone else playing?').click()
  await input.waitFor()
  assert.equal(await input.inputValue(), '')
  await name('Mia')
  await has(status, "You're #1 today")
  await has(rows, 'Mia')
  assert.deepEqual(await cells(rows), [['1', 'Mia you', '900'], ['2', 'Ann', '500']])
})

test('changing your mind about Someone else playing? goes back to the first player', async (t) => {
  const { page, play, name, button, entry, state } = await setup(t)
  await play({ points: 500 })
  await name('Ann')
  await button('Someone else playing?').click()
  await entry.getByRole('button', { name: 'Ann', exact: true }).click()
  await has(entry, 'Playing as Ann')
  assert.equal(await page.evaluate(() => window.ShwimpScores.create({ game: 'demo' }).players.length), 1)
  assert.equal(state.requests.filter((request) => request === 'PUT /v1/player').length, 1)
})

test('Cancel after Someone else playing? brings the first player back, and their unsent run', async (t) => {
  const { page, play, name, button, entry, input, status, rows, state } = await setup(t)
  const people = () => page.evaluate(() => window.ShwimpScores.create({ game: 'demo' }).players)
  await play({ points: 500 })
  await name('Ann')
  await button('Someone else playing?').click()
  await button('Cancel').click()
  await has(entry, 'Playing as Ann')
  assert.ok(await input.isHidden())
  assert.deepEqual(await people(), [{ handle: 'Ann', active: true }])

  state.fail = '/v1/scores'
  assert.equal((await play({ points: 900 })).status, 'local')
  state.fail = null
  await button('Someone else playing?').click()
  await input.waitFor()
  assert.ok(await button('Skip').isHidden())
  await button('Cancel').click()
  await has(entry, 'Playing as Ann')
  await has(status, "You're #1 today")
  await has(rows, '900')
  assert.deepEqual(await cells(rows), [['1', 'Ann you', '900']])
  assert.equal(state.requests.filter((request) => request === 'PUT /v1/player').length, 1)
})

test('once someone else has played, Skip keeps only their run off the board', async (t) => {
  const { page, play, name, button, input, status, state } = await setup(t)
  await play({ points: 500 })
  await name('Ann')
  await button('Someone else playing?').click()
  await play({ points: 700 }) // played on without choosing a name
  await button('Skip').click()
  await input.waitFor({ state: 'hidden' })
  await has(status, 'this device')
  assert.equal(state.requests.filter((request) => request === 'POST /v1/scores').length, 1)
  assert.equal(await page.evaluate(() => window.ShwimpScores.create({ game: 'demo' }).player), null)
})

test('Change name renames existing rows', async (t) => {
  const { play, name, button, input, rows, advance } = await setup(t)
  await play({ points: 500 })
  await name('Ann')
  await has(rows, 'Ann')
  await advance(15_000)
  await button('Change name').click()
  assert.equal(await input.inputValue(), 'Ann')
  await name('Annie')
  await has(rows, 'Annie')
  assert.deepEqual(await cells(rows), [['1', 'Annie you', '500']])
})

test('Remove my scores asks first, then clears them', async (t) => {
  const { play, name, button, entry, rows, advance, page, state } = await setup(t)
  await play({ points: 500 })
  await name('Ann')
  await has(rows, 'Ann')
  await button('Change name').click()
  await button('Remove my scores').click()
  await button('Keep them').click()
  assert.ok(!state.requests.includes('DELETE /v1/player'))
  await advance(15_000)
  await button('Change name').click()
  await button('Remove my scores').click()
  await button('Remove').click()
  await has(entry.getByRole('status'), 'removed')
  await has(page.locator('score-board'), 'No scores yet')
  assert.equal(await rows.count(), 0)
})

test('service down: “Scores are napping. Your best still counts here.” plus the local best', async (t) => {
  const { page, play, board, status, state, input } = await setup(t)
  await page.evaluate(() => localStorage.setItem('shwimp-scores:v1:best:demo/points@1', '1234'))
  state.down = true
  await page.reload()
  await has(board, 'Scores are napping. Your best still counts here.')
  await has(board, '1,234')
  await play({ points: 5_000 })
  await has(status, 'Scores are napping. Your best still counts here.')
  assert.equal(await input.isVisible(), false)
})

test('opened from disk (file://): posts when online, still works offline', async (t) => {
  const folder = await mkdtemp(join(tmpdir(), 'shwimp-scores-'))
  t.after(() => rm(folder, { recursive: true }))
  await mkdir(join(folder, 'demo'))
  await mkdir(join(folder, 'dist'))
  await copyFile(fileURLToPath(new URL('../../demo/index.html', import.meta.url)), join(folder, 'demo/index.html'))
  await writeFile(join(folder, 'dist/shwimp-scores.dev.js'), demo.library)
  const { page, state, play } = await openDemo(t, browser, pathToFileURL(join(folder, 'demo/index.html')).href)
  assert.equal((await play({ points: 500 })).status, 'needs-handle')
  await page.locator('score-entry').getByRole('textbox').fill('Ann')
  await page.keyboard.press('Enter')
  await has(page.locator('score-board tbody tr'), 'Ann')
  state.down = true
  assert.equal((await play({ points: 900 })).status, 'local')
  assert.deepEqual(state.errors, [])
})

test('neither component takes focus when it appears', async (t) => {
  const { page, play, input } = await setup(t)
  await page.evaluate(() => document.querySelector('select, button').focus())
  const focused = () => page.evaluate(() => document.activeElement.tagName)
  const before = await focused()
  await play({ points: 500 })
  await input.waitFor()
  await page.evaluate(() => {
    const board = document.createElement('score-board')
    board.setAttribute('game', 'demo')
    board.setAttribute('board', 'time')
    document.body.append(board)
  })
  await page.waitForTimeout(100)
  assert.ok(['SELECT', 'BUTTON'].includes(before))
  assert.equal(await focused(), before)
})

test('typing carries on undisturbed while scores update in the background', async (t) => {
  const { page, play, input, open } = await setup(t)
  await play({ points: 500 })
  await input.click()
  await page.keyboard.type('An')
  const other = await open()
  await play({ points: 600 }, other)
  await other.locator('score-entry').getByRole('textbox').fill('Zed')
  await play({ points: 700 })
  await page.keyboard.type('n')
  assert.equal(await input.inputValue(), 'Ann')
})

test('keyboard only: tabs, form and links are reachable, with visible focus', async (t) => {
  const { page, play } = await setup(t)
  await play({ points: 500 })
  await page.locator('score-entry').getByRole('textbox').waitFor()
  await page.evaluate(() => {
    document.activeElement.blur()
    window.scrollTo(0, 0)
  })
  const reached = []
  for (let i = 0; i < 40; i++) {
    await page.keyboard.press('Tab')
    const found = await page.evaluate(() => {
      const host = document.activeElement
      const inner = host?.shadowRoot?.activeElement
      if (!inner) return null
      const { outlineStyle, outlineWidth } = getComputedStyle(inner)
      return { name: (inner.innerText || inner.tagName).trim(), visible: outlineStyle !== 'none' && parseFloat(outlineWidth) >= 2 }
    })
    if (found) reached.push(found)
  }
  const names = reached.map(({ name }) => name)
  for (const name of ['INPUT', 'Save', 'Skip', 'Today', 'Week', 'All time']) assert.ok(names.includes(name), `${name} in ${names}`)
  assert.ok(reached.every(({ visible }) => visible))
})

test('tabs switch the period and say which one is on', async (t) => {
  const { board, page, state } = await setup(t)
  await board.getByRole('button', { name: 'All time' }).click()
  await page.waitForFunction(() => document.querySelector('score-board').getAttribute('period') === 'all')
  assert.equal(await board.getByRole('button', { pressed: true }).innerText(), 'All time')
  assert.match(await board.locator('caption').innerText(), /All time/i)
  assert.ok(state.requests.length > 0)
})

test('results are announced through a polite live region; the board is a real table with a caption', async (t) => {
  const { play, name, entry, status, board } = await setup(t)
  assert.equal(await status.getAttribute('aria-live'), 'polite')
  await play({ points: 500 })
  await name('Ann')
  await has(status, "You're #1 today")
  assert.ok(await entry.isVisible())
  const table = board.getByRole('table', { name: /Points/ })
  await table.waitFor()
  assert.equal(await table.getByRole('columnheader').count(), 3)
})

test('styles from the page do not leak in; variables and parts restyle it', async (t) => {
  const { page, play, name, rows } = await setup(t)
  await play({ points: 500 })
  await name('Ann')
  await has(rows, 'Ann')
  const look = () =>
    rows.first().evaluate((row) => {
      const { color, fontSize, textTransform, letterSpacing, backgroundColor } = getComputedStyle(row.cells[2])
      return { color, fontSize, textTransform, letterSpacing, backgroundColor }
    })
  await page.evaluate(() => { document.documentElement.className = '' })
  const before = await look()
  assert.equal(before.fontSize, '16px')
  const add = (css) => page.addStyleTag({ content: css })
  // Snow Taxi sets its page font to about 2px and turns off selecting and touch.
  await add(`html, body { font-size: 2px; user-select: none; touch-action: none }
    * { color: rgb(255, 0, 0); font-size: 3px; text-transform: uppercase; letter-spacing: 9px; line-height: 1 }
    td, input, button { background: rgb(0, 255, 0) !important }`)
  assert.deepEqual(await look(), before)
  await add('score-board { --score-text: rgb(1, 2, 3); --score-size: 20px } score-board::part(value) { letter-spacing: 2px }')
  const after = await look()
  assert.deepEqual([after.color, after.fontSize, after.letterSpacing], ['rgb(1, 2, 3)', '20px', '2px'])
})

test('the handle box can be selected and tapped even where the page turns that off', async (t) => {
  const { page, play, input } = await setup(t)
  await page.addStyleTag({ content: 'html, body, score-entry { user-select: none; touch-action: none }' })
  await play({ points: 500 })
  const style = await input.evaluate((element) => {
    const { userSelect, touchAction, fontSize } = getComputedStyle(element)
    return { userSelect, touchAction, fontSize }
  })
  assert.deepEqual(style, { userSelect: 'text', touchAction: 'auto', fontSize: '16px' })
})

test('a board asks for nothing while it is out of sight', async (t) => {
  const { page, state } = await setup(t)
  await page.evaluate(() => {
    const panel = document.createElement('div')
    panel.id = 'panel'
    panel.style.display = 'none'
    panel.innerHTML = '<score-board game="demo" board="stage"></score-board>'
    document.body.prepend(panel)
  })
  await page.waitForTimeout(300)
  const asked = () => state.requests.filter((request) => request.includes('/stage')).length
  assert.equal(asked(), 0)
  await page.evaluate(() => { document.getElementById('panel').style.display = '' })
  await has(page.locator('#panel score-board'), 'No scores yet')
  assert.equal(asked(), 1)
})

test('handles are shown as text, never as HTML', async (t) => {
  const { page, db, rival, rows } = await setup(t)
  await rival('Zed', 300)
  await db.prepare('UPDATE people SET handle = ?').bind('<img src=x onerror=boom()>').run()
  await page.reload()
  await has(rows, '<img')
  assert.equal(await page.evaluate(() => document.querySelector('score-board').shadowRoot.querySelectorAll('img').length), 0)
})
