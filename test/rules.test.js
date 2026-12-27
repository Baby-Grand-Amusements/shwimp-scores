import { test } from 'node:test'
import assert from 'node:assert/strict'
import { getBoard } from '../boards/index.js'
import { boardKey, checkScore, periodKeys, sortValue } from '../service/src/rules.js'

const cart = getBoard('midnight-zoomies', 'cart-attack')
const taxiTime = getBoard('shwimps-snow-taxi', 'time')
const endless = getBoard('demo', 'endless')

test('period keys', () => {
  assert.deepEqual(periodKeys(Date.UTC(2026, 11, 27, 12)), {
    today: 'd:2026-12-27',
    week: 'w:2026-12-21',
    all: 'all'
  })
})

test('weeks start Monday, UTC', () => {
  assert.equal(periodKeys(Date.UTC(2026, 11, 27, 23, 59)).week, 'w:2026-12-21') // Sunday
  assert.equal(periodKeys(Date.UTC(2026, 11, 28)).week, 'w:2026-12-28')
  assert.equal(periodKeys(Date.UTC(2027, 0, 1)).week, 'w:2026-12-28') // across a year
})

test('board keys carry the season', () => {
  assert.equal(boardKey(cart), 'midnight-zoomies/cart-attack@1')
  assert.equal(boardKey({ ...cart, season: 2 }), 'midnight-zoomies/cart-attack@2')
})

test('sort values put the better score first', () => {
  assert.ok(sortValue(cart, 500) < sortValue(cart, 300))
  assert.ok(sortValue(taxiTime, 60_000) < sortValue(taxiTime, 90_000))
})

test('score checks', () => {
  assert.equal(checkScore(cart, 18450, 40_000), null)
  assert.equal(checkScore(cart, 18450, 35_000), null) // five seconds of slack
  assert.equal(checkScore(cart, 18450, 34_999), 'too_fast')
  assert.equal(checkScore(cart, 200_001, 60_000), 'out_of_range')
  assert.equal(checkScore(cart, 49, 60_000), 'out_of_range')
  assert.equal(checkScore(cart, 1.5, 60_000), 'bad_value')
  assert.equal(checkScore(cart, '18450', 60_000), 'bad_value')
  assert.equal(checkScore(cart, NaN, 60_000), 'bad_value')
  assert.equal(checkScore(taxiTime, 90_000, 85_000), null)
  assert.equal(checkScore(taxiTime, 90_001, 85_000), 'too_fast') // claims more time than passed
  assert.equal(checkScore(endless, 1_500, 10_000), null)
  assert.equal(checkScore(endless, 1_501, 10_000), 'too_fast') // 100/s × (10 + 5) s
})

test('the fastest ride Snow Taxi allows is posted', () => {
  // A bot that never puts a paw wrong needs 6.35 seconds in the real game.
  assert.equal(checkScore(taxiTime, 6_350, 6_350), null)
  assert.equal(checkScore(getBoard('shwimps-snow-taxi', 'coins'), 2_196, 6_350), null)
  assert.ok(taxiTime.min <= 5_500) // the library doesn't send anything below this
})
