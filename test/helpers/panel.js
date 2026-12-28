// What the results panels of the games have in common.
import assert from 'node:assert/strict'

// What the database calls today, this week and all time.
export function periodKeys(now) {
  const day = (time) => new Date(time).toISOString().slice(0, 10)
  const sinceMonday = (new Date(now).getUTCDay() + 6) % 7
  return { today: `d:${day(now)}`, week: `w:${day(now - sinceMonday * 86_400_000)}`, all: 'all' }
}

// Notes what can be seen of the panel, and where, on every frame. parts: name → selector.
export const film = (page, parts) => page.evaluate((parts) => {
  const inside = (name, part) => document.querySelector(name)?.shadowRoot.querySelector(part) // some panels are built when they open
  const find = {
    ...Object.fromEntries(Object.entries(parts).map(([name, selector]) => [name, () => document.querySelector(selector)])),
    entry: () => inside('score-entry', '.box'),
    board: () => inside('score-board', '.box')
  }
  const names = Object.keys(find)
  const place = (element) => (element ? Object.values(element.getBoundingClientRect().toJSON()).map((side) => Math.round(side)).join() : 'missing')
  const rows = () => {
    const [table, ghost] = [inside('score-board', 'table'), inside('score-board', '.ghost')]
    if (!table) return ''
    return `${table.tBodies[0].innerText} at ${getComputedStyle(table).opacity}${ghost ? ` over ${ghost.innerText}` : ''}`
  }
  const said = (element) => (element?.checkVisibility() ? `${element.innerText.trim()} at ${getComputedStyle(element).opacity}` : '')
  window.frames = []
  const frame = () => {
    const seen = names.filter((name) => find[name]()?.checkVisibility({ visibilityProperty: true }))
    window.frames.push({
      seen: seen.join(' ') || 'nothing',
      ...(seen.length > 0 && {
        // The name form may come and go inside its own box. Everything else has to keep still.
        places: names.filter((name) => name !== 'entry').map((name) => `${name} ${place(find[name]())}`).join(' | '),
        rows: rows(),
        said: [said(inside('score-entry', 'p')), said(inside('score-board', '.rows > p'))].join(' / ')
      })
    })
    requestAnimationFrame(frame)
  }
  frame()
}, parts)

// The different looks since the last call, in order. With "seen" alone, that includes nothing at all.
export const filmed = (page, ...keys) => page.evaluate((keys) => {
  const frames = keys.includes('seen') ? window.frames : window.frames.filter(({ places }) => places)
  window.frames = []
  const looks = frames.map((frame) => keys.map((key) => frame[key]).join(' | '))
  return looks.filter((look, index) => look !== looks[index - 1])
}, keys)

export async function assertOneLook(page, ...keys) {
  const looks = await filmed(page, ...keys)
  assert.equal(looks.length, 1, looks.join('\n'))
  return looks[0]
}

// Five players with long names ahead, so the player's own row shows below the others.
export const addRivals = (db, boardKey, value) =>
  db.batch(Array.from({ length: 5 }, (_, i) => `rival${i}`).flatMap((id, i) => [
    db.prepare('INSERT INTO people (id, handle, fold, owner_key, created_at) VALUES (?1, ?2, ?2, ?1, 0)').bind(id, `WWWW Rival WWW ${i}`),
    ...Object.values(periodKeys(Date.now())).map((period) =>
      db.prepare('INSERT INTO bests (board_key, period, person_id, value, sort_value, achieved_at, run_id) VALUES (?1, ?2, ?3, ?4, -?4, 0, ?3)')
        .bind(boardKey, period, id, value - i))
  ]))

// What is wrong with how the panel fits its room, and how much of it has to be scrolled to.
export const fits = (page, label, { panel, room, button }) => page.evaluate(([label, panel, room, button]) => {
  const host = document.querySelector(panel)
  const box = host.getBoundingClientRect()
  const around = room ? document.querySelector(room).getBoundingClientRect() : { top: 0, left: 0, right: innerWidth, bottom: innerHeight }
  const problems = []
  if (box.top < around.top - 0.5 || box.bottom > around.bottom + 0.5 || box.left < around.left - 0.5 || box.right > around.right + 0.5) problems.push('panel leaves its frame')
  if (host.scrollWidth > host.clientWidth) problems.push('panel scrolls sideways')
  const main = document.querySelector(button).getBoundingClientRect()
  if (main.top < box.top || main.bottom > box.bottom) problems.push('the first button is out of sight')
  const seen = [...host.querySelectorAll('*')].filter((part) => part.checkVisibility())
  for (const part of seen) {
    const { left, right } = part.getBoundingClientRect()
    if (left < box.left - 0.5 || right > box.right + 0.5) problems.push(`${part.localName} ${part.id} sticks out`)
  }
  const scores = seen.filter((part) => ['score-board', 'score-entry'].includes(part.localName)).map((part) => part.getBoundingClientRect())
  for (const part of seen.filter(({ localName }) => localName === 'button')) {
    const { left, right, top, bottom } = part.getBoundingClientRect()
    if (scores.some((area) => left < area.right && right > area.left && top < area.bottom && bottom > area.top)) problems.push(`button ${part.id} covers the scores`)
  }
  for (const element of host.querySelectorAll('score-board, score-entry'))
    for (const part of element.shadowRoot.querySelectorAll('*'))
      if (part.scrollWidth > part.clientWidth + 1 && getComputedStyle(part).display !== 'inline' && !part.closest('.sr')) problems.push(`${element.localName} ${part.localName} is cut off`)
  return { problems: problems.map((problem) => `${label}: ${problem}`), over: host.scrollHeight - host.clientHeight }
}, [label, panel, room, button])
