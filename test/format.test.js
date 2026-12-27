import { test } from 'node:test'
import assert from 'node:assert/strict'
import { formatScore } from '../shared/format.js'

test('formats', () => {
  assert.equal(formatScore({ format: 'points' }, 24150), '24,150')
  assert.equal(formatScore({ format: 'time' }, 93400), '1:33.4')
  assert.equal(formatScore({ format: 'time' }, 59990), '0:59.9') // truncates, never flatters
  assert.equal(formatScore({ format: 'time' }, 61005), '1:01.0')
  assert.equal(formatScore({ format: 'cash' }, 1200), '$1,200')
  assert.equal(formatScore({ format: 'cash' }, -120), '−$120')
  assert.equal(formatScore({ format: 'count', unit: 'cleared' }, 7), '7 cleared')
  assert.equal(formatScore({ format: 'stage', labels: ['Dusk', 'Mire'] }, 1), 'Mire')
})

test('a stage the labels do not cover still shows something', () => {
  assert.equal(formatScore({ format: 'stage', labels: ['Dusk'] }, 4), '4')
})
