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

test('a slow ride in Snow Taxi keeps its coins, however long it took', () => {
  const ride = 86_000_000 // just under a day, when its ticket ends
  assert.equal(checkScore(taxiTime, ride, ride), null)
})

test('the best and worst shifts Midnight Bakery allows are posted', () => {
  // Every treat on a royal or double tray, all the yarn, every jam jumped, and the full speed bonus.
  // Walking from the ovens to the tables and back six times takes longer than this.
  assert.equal(checkScore(getBoard('shwimps-midnight-bakery', 'cozy'), 2_825, 6_000), null)
  assert.equal(checkScore(getBoard('shwimps-midnight-bakery', 'rush'), 3_550, 8_000), null)
  assert.equal(checkScore(getBoard('shwimps-midnight-bakery', 'cozy'), 780, 7_200_000), null)
  assert.equal(checkScore(getBoard('shwimps-midnight-bakery', 'cozy'), 60_000, 60_000), 'out_of_range')
})

test('the fastest scoring Pulse Drive allows is posted', () => {
  // A bot that can't be hit, over 1, 10 and 40 minutes of the real game.
  const drive = getBoard('pulse-drive', 'score')
  for (const [minutes, score] of [[1, 261_780], [10, 5_625_680], [40, 42_434_780]])
    assert.equal(checkScore(drive, score * 1.5, minutes * 60_000), null)
  // The longer a run, the faster it scores: waves pay more each time, and Encore has no top level.
  // A bot that takes real hits passes 648 million in 2.5 hours. One that can't be hit passes 2.2 billion in 5.
  assert.equal(checkScore(drive, 648_464_400 * 1.5, 9_000_000), null)
  assert.equal(checkScore(drive, 2_203_966_844 * 1.5, 18_000_000), null)
  assert.equal(checkScore(drive, 65, 7_000), null) // one kill, then hit three times
  assert.equal(checkScore(drive, 100_000_000, 60_000), 'too_fast')
})

test('every invoice Moving Company can write is posted', () => {
  // The most and least each job can come to: nothing broken in no time, and everything broken with every window.
  const jobs = { bungalow: [820, -845], loft: [1_280, -700], estate: [1_615, -480], arcade: [1_445, -565], observatory: [1_900, -420] }
  for (const [id, invoices] of Object.entries(jobs))
    for (const total of invoices) assert.equal(checkScore(getBoard('shwimps-moving-company', id), total, 9_000), null, `${id} ${total}`)
  assert.equal(checkScore(getBoard('shwimps-moving-company', 'loft'), 10_000, 60_000), 'out_of_range')
})
