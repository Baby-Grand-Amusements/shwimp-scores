import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { cleanHandle } from '../service/src/handle.js'

const list = (name) => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'))

test('handles', () => {
  for (const h of ['Robin', 'noodle_boss', 'Al', 'xX-Cat-Xx', 'player 123456', 'Scunthorpe', 'x'.repeat(16)])
    assert.equal(cleanHandle(h).ok, true, h)
  assert.deepEqual(cleanHandle('  Tuna   Queen '), { ok: true, handle: 'Tuna Queen', fold: 'tuna queen' })
  for (const h of ['', 'a', '1234', 'x'.repeat(17), 'cat1234567', '<b>hi</b>', 'a.com', 'Дилан', 'cat\u200bnip', 'tuna\nqueen', null, 7, {}, undefined])
    assert.equal(cleanHandle(h).ok, false, String(h))
})

test('names that sound official are refused as whole handles only', () => {
  for (const h of ['admin', 'Admin', 'ad min', 'MODERATOR', 'mod', '_mod_', 'Adm1n', 'The Admin', 'administrator', 'owner', 'staff', 'Official', 'dills122', 'Shwimp Dev'])
    assert.equal(cleanHandle(h).ok, false, h)
  for (const h of ['modest', 'Admiral', 'Theodora', 'Shwimp', 'Shwimp Fan', 'Downer']) assert.equal(cleanHandle(h).ok, true, h)
})

test('a refusal gives no reason', () => {
  assert.deepEqual(cleanHandle('shit'), { ok: false })
})

test('rude handles are refused, however they are disguised', () => {
  assert.deepEqual(list('refused-handles').filter((h) => cleanHandle(h).ok), [])
})

test('everyday names are not mistaken for rude ones', () => {
  assert.deepEqual(list('allowed-handles').filter((h) => !cleanHandle(h).ok), [])
})
