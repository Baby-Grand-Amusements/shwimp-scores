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

test('typing a name is not taken for one of the page\'s own settings', async (t) => {
  const { page, play, input } = await setup(t)
  await play({ points: 500 })
  await page.evaluate(() => {
    window.changed = 0 // the way a panel listens to every slider inside it
    document.body.addEventListener('input', () => window.changed++)
  })
  await input.pressSequentially('Ann')
  assert.equal(await page.evaluate(() => window.changed), 0)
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

// macOS sends no release for Caps Lock going on, nor for a key let go while Command is down.
for (const [what, press] of [
  ['Caps Lock', (page) => page.keyboard.down('CapsLock')],
  ['a paste', async (page) => {
    await page.keyboard.down('Meta')
    await page.evaluate(() => {
      const input = document.querySelector('score-entry').shadowRoot.querySelector('input')
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'v', code: 'KeyV', metaKey: true, bubbles: true, composed: true }))
    })
    await page.keyboard.up('Meta')
  }]
])
  test(`the form closes after Enter even though ${what} was never let go`, async (t) => {
    const { page, play, input, status } = await setup(t)
    await play({ points: 500 })
    await input.fill('Ann')
    await press(page)
    await page.keyboard.press('Enter')
    await has(status, "You're #1 today")
    await input.waitFor({ state: 'hidden', timeout: 2_000 })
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

test('a name that means something in JavaScript gets a tag too', async (t) => {
  const { play, name, rows, rival } = await setup(t)
  await rival('constructor', 900)
  await play({ points: 500 })
  await name('constructor')
  await has(rows, 'you')
  for (const [, handle] of await cells(rows)) assert.match(handle, /^constructor #[0-9A-F]{3}/)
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

test('someone else can take over while the last score is still being sent', async (t) => {
  const { play, name, button, input, status, state } = await setup(t)
  await play({ points: 500 })
  await name('Ann')
  await has(status, "You're #1 today")
  state.delay = 500
  const slow = play({ points: 600 })
  await has(status, 'Sending your score…')
  await button('Someone else playing?').click()
  await play({ points: 700 })
  await slow
  await button('Skip').click()
  await input.waitFor({ state: 'hidden' })
  await has(status, 'this device')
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

test('a clicked tab leaves the keys to the game; one reached with the keyboard keeps its place', async (t) => {
  const { board, page } = await setup(t)
  await listen(page)
  const week = board.getByRole('button', { name: 'Week' })
  await week.click()
  await page.keyboard.press('Escape')
  assert.ok((await heard(page)).includes('keydown Escape'))
  await week.focus()
  await page.keyboard.press('Enter')
  assert.equal(await page.evaluate(() => document.querySelector('score-board').shadowRoot.activeElement?.textContent), 'Week')
})

// Notes what is on screen in every frame, until the returned function is called.
async function film(page, selector) {
  await page.waitForTimeout(250) // whatever came before has faded
  await page.evaluate((selector) => {
    const seen = (window.film = [])
    const began = performance.now()
    const opacity = (element) => (element ? getComputedStyle(element).opacity * opacity(element.parentElement) : 1)
    const frame = () => {
      if (window.film !== seen) return
      const root = document.querySelector(selector)?.shadowRoot
      if (root) {
        const table = root.querySelector('table')
        const message = [...root.querySelectorAll('p')].find((p) => p.checkVisibility() && p.textContent)
        seen.push({
          at: performance.now() - began,
          height: root.querySelector('.box').getBoundingClientRect().height,
          rows: table ? [...table.tBodies[0].rows].map((row) => row.cells[1].textContent).join() : '',
          shown: table ? opacity(table.parentElement) : 1,
          message: message?.textContent ?? '',
          messageShown: message ? opacity(message) : 0
        })
      }
      requestAnimationFrame(frame)
    }
    frame()
  }, selector)
  return () => page.evaluate(() => {
    const seen = window.film
    window.film = null
    return seen
  })
}
const spread = (frames) => Math.max(...frames.map(({ height }) => height)) - Math.min(...frames.map(({ height }) => height))

// Two players today, four in all.
async function busyBoard(t) {
  const context = await setup(t)
  const { db, page, rival, rows } = context
  for (const [name, value] of [['Cat a', 900], ['Cat b', 800], ['Cat c', 700]]) await rival(name, value)
  await db.prepare("DELETE FROM bests WHERE period LIKE 'd:%' AND value < 900").run()
  await rival('Cat d', 600)
  await page.reload()
  await has(rows, 'Cat d')
  assert.equal(await rows.count(), 2)
  return context
}

test('switching tabs keeps the scores on screen until the next ones are in, and nothing moves', async (t) => {
  const { board, page, rows, state } = await busyBoard(t)
  state.delay = 300
  const stop = await film(page, 'score-board')
  await board.getByRole('button', { name: 'All time' }).click()
  await has(rows, 'Cat c')
  await page.waitForTimeout(250)
  const frames = await stop()
  assert.deepEqual([...new Set(frames.map(({ rows }) => rows))], ['Cat a,Cat d', 'Cat a,Cat b,Cat c,Cat d'])
  assert.deepEqual([...new Set(frames.map(({ message }) => message))], [''])
  assert.ok(spread(frames) < 1, `the board changed size by ${spread(frames)}px`)
})

test('an empty board, a full one and one that can’t load are all the same size', async (t) => {
  const { board, page, state } = await busyBoard(t)
  const stop = await film(page, 'score-board')
  await board.evaluate((element) => element.setAttribute('board', 'count'))
  await has(board, 'No scores yet')
  state.down = true
  await board.evaluate((element) => element.setAttribute('board', 'cash'))
  await has(board, 'Scores are napping')
  const frames = await stop()
  assert.ok(spread(frames) < 1, `the board changed size by ${spread(frames)}px`)
  // The room kept for missing rows has no lines of its own.
  const lines = await board.locator('.spare td').evaluateAll((all) => all.map((cell) => getComputedStyle(cell).borderTopColor))
  assert.ok(lines.length > 0)
  assert.deepEqual([...new Set(lines)], ['rgba(0, 0, 0, 0)'])
})

test('going back to a tab shows its scores at once, without asking again', async (t) => {
  const { board, page, rows, state } = await busyBoard(t)
  await board.getByRole('button', { name: 'All time' }).click()
  await has(rows, 'Cat c')
  state.delay = 1_000
  const asked = state.requests.length
  const next = await page.evaluate(async () => {
    const root = document.querySelector('score-board').shadowRoot
    root.querySelector('.tab').click()
    await new Promise(requestAnimationFrame)
    return root.querySelector('table').tBodies[0].rows.length
  })
  assert.equal(next, 2)
  await page.waitForTimeout(200)
  assert.equal(state.requests.length, asked)
})

test('old scores dim only when the next ones are slow to come', async (t) => {
  const { board, page, rows, state } = await busyBoard(t)
  let stop = await film(page, 'score-board')
  await board.getByRole('button', { name: 'All time' }).click()
  await has(rows, 'Cat c')
  await page.waitForTimeout(200)
  assert.ok((await stop()).every(({ shown }) => shown > 0.95))

  state.delay = 800
  stop = await film(page, 'score-board')
  await board.getByRole('button', { name: 'Week' }).click()
  await page.waitForTimeout(600)
  assert.equal(await board.locator('[aria-busy=true]').count(), 1)
  await board.locator('[aria-busy=true]').waitFor({ state: 'detached' })
  await page.waitForTimeout(300)
  const frames = await stop()
  assert.ok(frames.filter(({ at }) => at < 100).every(({ shown }) => shown > 0.95))
  assert.ok(Math.min(...frames.map(({ shown }) => shown)) < 0.6)
  assert.equal(frames.at(-1).shown, 1)
})

test('“Loading scores…” shows only when the first scores are slow to come', async (t) => {
  const { page, state } = await setup(t)
  state.delay = 900
  const stop = await film(page, '#new')
  await page.evaluate(() => {
    const board = document.createElement('score-board')
    for (const [name, value] of Object.entries({ id: 'new', game: 'demo', board: 'time' })) board.setAttribute(name, value)
    document.querySelector('main').prepend(board)
  })
  await has(page.locator('#new'), 'No scores yet')
  const frames = (await stop()).filter(({ message }) => message.startsWith('Loading'))
  const { at } = frames[0]
  assert.ok(frames.filter((frame) => frame.at < at + 300).every(({ messageShown }) => messageShown < 0.05))
  assert.ok(frames.at(-1).messageShown > 0.95)
  assert.ok(spread(frames) < 1)
})

test('an update with nothing new leaves the rows alone', async (t) => {
  const { page, state } = await busyBoard(t)
  const asked = () => state.requests.filter((request) => request.endsWith('/points')).length
  const before = asked()
  await page.evaluate(() => {
    window.row = document.querySelector('score-board').shadowRoot.querySelector('tbody tr')
    window.dispatchEvent(new StorageEvent('storage', { key: null }))
  })
  for (let i = 0; i < 50 && asked() === before; i++) await page.waitForTimeout(20)
  await page.waitForTimeout(150)
  assert.equal(asked(), before + 1)
  assert.equal(await page.evaluate(() => window.row.isConnected && window.row.closest('tbody') !== null), true)
})

test('the name box glides to its new size, unless the player asked for less motion', async (t) => {
  const { page, play, name, button, input, status } = await setup(t)
  const sizes = async (act) => {
    const stop = await film(page, 'score-entry')
    await act()
    await page.waitForTimeout(350)
    return new Set((await stop()).map(({ height }) => height)).size
  }
  await play({ points: 500 })
  assert.ok((await sizes(() => name('Ann'))) >= 4)
  await has(status, "You're #1 today")
  await page.emulateMedia({ reducedMotion: 'reduce' })
  assert.equal(await sizes(async () => {
    await button('Change name').click()
    await input.waitFor()
  }), 2)
})

test('a name box that opens along with the results is its full size from the start', async (t) => {
  const { page } = await setup(t)
  // The run's ticket arrives while the player is still playing.
  await Promise.all([
    page.waitForResponse((response) => response.url().endsWith('/v1/runs') && response.request().method() === 'POST'),
    page.evaluate(() => { window.run = window.ShwimpScores.create({ game: 'demo' }).start() })
  ])
  const stop = await film(page, '#new')
  await page.evaluate(() => {
    window.run.finish({ points: 500 })
    const entry = document.createElement('score-entry')
    entry.id = 'new'
    entry.setAttribute('game', 'demo')
    document.querySelector('main').prepend(entry)
  })
  await page.locator('#new').getByRole('textbox').waitFor()
  await page.waitForTimeout(300)
  const frames = (await stop()).filter(({ message }) => message.startsWith('Nice run!'))
  assert.ok(frames.length > 5)
  assert.ok(spread(frames) < 1, `the box changed size by ${spread(frames)}px`)
})

test('the board glides when it makes room for the player’s own row', async (t) => {
  const { page, play, name, rows } = await setup(t)
  await play({ points: 500 })
  const stop = await film(page, 'score-board')
  await name('Ann')
  await has(rows, 'Ann')
  await page.waitForTimeout(300)
  const heights = (await stop()).map(({ height }) => height)
  assert.ok(new Set(heights).size >= 4)
  assert.ok(heights.every((height, index) => index === 0 || height > heights[index - 1] - 0.1), `it only grows: ${heights}`)
})

test('“Sending your score…” shows only when the answer is slow to come', async (t) => {
  const { page, play, name, state, status } = await setup(t)
  await play({ points: 500 })
  await name('Ann')
  await has(status, "You're #1 today")
  const sending = async (delay, value) => {
    state.delay = delay
    const stop = await film(page, 'score-entry')
    await play({ points: value })
    await page.waitForTimeout(300)
    const frames = await stop()
    assert.ok(spread(frames) < 1, `the box changed size by ${spread(frames)}px`)
    const sent = frames.filter(({ message }) => message.startsWith('Sending'))
    const most = (some) => Math.max(0, ...some.map(({ messageShown }) => messageShown))
    // Counted from when the score left, because on a busy computer even a quick answer can take its time.
    return { atFirst: most(sent.filter(({ at }) => at - sent[0].at < 300)), inTheEnd: most(sent) }
  }
  assert.ok((await sending(60, 600)).atFirst < 0.05)
  const slow = await sending(900, 700)
  assert.ok(slow.atFirst < 0.05)
  assert.ok(slow.inTheEnd > 0.95)
})

test('trying another refused name keeps the message in place while it is checked', async (t) => {
  const { page, play, entry, input, button, state } = await setup(t)
  await play({ points: 500 })
  await input.fill('shit')
  await button('Save').click()
  await has(entry, 'Try a different name.')
  await page.waitForTimeout(300)
  state.delay = 200
  const stop = await film(page, 'score-entry')
  await input.fill('fuck')
  await button('Save').click()
  await page.waitForTimeout(600)
  const frames = await stop()
  assert.ok(spread(frames) < 1, `the box changed size by ${spread(frames)}px`)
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

test('a game can keep the components unseen with visibility while their scores load', async (t) => {
  const { page, play, entry, board, rows, name } = await setup(t)
  await play({ points: 500 })
  await name('Ann')
  await has(rows, 'Ann')
  const seen = () => page.evaluate(() =>
    ['score-entry', 'score-board'].flatMap((name) => [...document.querySelector(name).shadowRoot.querySelectorAll('*')])
      .filter((part) => part.checkVisibility({ visibilityProperty: true })).length)
  assert.ok(await seen() > 0)
  await page.waitForTimeout(400) // until the name form is done closing
  await page.addStyleTag({ content: '.later { visibility: hidden }' })
  await page.evaluate(() => document.body.classList.add('later'))
  assert.equal(await seen(), 0)
  await play({ points: 700 })
  await page.waitForFunction(() => document.querySelector('score-board').shadowRoot.querySelector('tbody').textContent.includes('700'), null, { polling: 'raf' })
  assert.equal(await seen(), 0)
  // Nothing is still on its way in or out when the game shows them.
  const moving = await page.evaluate(() => {
    const board = document.querySelector('score-board').shadowRoot
    return ['score-entry', 'score-board'].flatMap((name) => document.querySelector(name).shadowRoot.getAnimations())
      .length + board.querySelectorAll('.ghost').length
  })
  assert.equal(moving, 0)
  await page.evaluate(() => document.body.classList.remove('later'))
  assert.ok(await entry.isVisible() && await board.isVisible() && await seen() > 0)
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
