import { test } from 'node:test'
import assert from 'node:assert/strict'
import { games, getBoard } from '../boards/index.js'

const FORMATS = ['points', 'time', 'cash', 'count', 'stage']

test('every board definition is complete and consistent', () => {
  const seen = new Set()
  for (const boards of Object.values(games)) {
    for (const board of boards) {
      const name = `${board.game}/${board.id}`
      assert.match(board.game, /^[a-z0-9]+(-[a-z0-9]+)*$/, name)
      assert.match(board.id, /^[a-z0-9]+(-[a-z0-9]+)*$/, name)
      assert.ok(!seen.has(name), `${name} is defined twice`)
      seen.add(name)
      assert.ok(board.name, name)
      assert.ok(FORMATS.includes(board.format), name)
      assert.ok(['high', 'low'].includes(board.better), name)
      assert.ok(Number.isSafeInteger(board.min) && Number.isSafeInteger(board.max), name)
      assert.ok(board.min < board.max, name)
      assert.ok(board.minSeconds > 0, name)
      assert.ok(Number.isSafeInteger(board.season) && board.season >= 1, name)
      if (board.format === 'count') assert.ok(board.unit, name)
      if (board.format === 'stage') assert.equal(board.labels.length, board.max + 1, name)
    }
  }
  assert.ok(seen.size > 6)
})

test('finds a board by game and id', () => {
  const board = getBoard('midnight-zoomies', 'cart-attack')
  assert.equal(board.game, 'midnight-zoomies')
  assert.equal(board.name, 'Cart Attack')
  assert.equal(board.better, 'high')
  assert.equal(getBoard('shwimps-snow-taxi', 'time').better, 'low')
})

test('unknown games, boards and object property names find nothing', () => {
  assert.equal(getBoard('midnight-zoomies', 'nope'), null)
  assert.equal(getBoard('nope', 'classic'), null)
  assert.equal(getBoard('constructor', 'name'), null)
  assert.equal(getBoard('__proto__', 'toString'), null)
})

test('only the demo boards are marked for development', () => {
  for (const [game, boards] of Object.entries(games))
    for (const board of boards) assert.equal(board.dev === true, game === 'demo', `${game}/${board.id}`)
})

test('every crossing and every hunt has a board of its own', () => {
  const ids = (game) => games[game].map((board) => board.id)
  assert.equal(ids('dills122-six-feet-downhill').length, 27)
  for (const id of ['daisy-hill', 'daisy-hill-night', 'the-last-mile-night', 'sunrise-garden', 'first-light'])
    assert.ok(ids('dills122-six-feet-downhill').includes(id), id)
  assert.equal(ids('dills122-thar-she-blows-back').length, 24)
  for (const id of ['first-blood', 'pilots-end', 'the-last-whaler-black-tide'])
    assert.ok(ids('dills122-thar-she-blows-back').includes(id), id)
})
