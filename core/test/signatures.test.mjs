import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { SignatureVault, PLACEHOLDER_SIGNATURE, canonicalJSON } from '../lib/signatures.mjs'

const vaultFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'agy-native-sig-')), 'signature-vault.json')
const DAY = 24 * 60 * 60 * 1000

test('canonicalJSON ignores key order and keeps array order', () => {
  assert.equal(canonicalJSON({ b: 1, a: { d: [2, 1], c: null } }), canonicalJSON({ a: { c: null, d: [2, 1] }, b: 1 }))
  assert.notEqual(canonicalJSON([1, 2]), canonicalJSON([2, 1]))
  assert.equal(canonicalJSON(undefined), 'null')
})

test('SignatureVault hides magpie signatures on tool calls and puts them back', () => {
  const file = vaultFile()
  const parts = [
    { functionCall: { id: 'call_1', name: 'view_file', args: { path: 'a', lines: [1, 2] } }, thoughtSignature: 'magpie-sig-1' },
    { functionCall: { name: 'list_dir', args: {} } },
    { text: 'thinking', thought: true, thoughtSignature: 'text-sig' },
  ]
  assert.equal(new SignatureVault(file).hide(parts), 1)
  assert.equal(parts[0].thoughtSignature, PLACEHOLDER_SIGNATURE)
  assert.equal(parts[1].thoughtSignature, PLACEHOLDER_SIGNATURE, 'a call without one gets the stand-in too, which Google accepts')
  assert.equal(parts[2].thoughtSignature, 'text-sig', 'only tool calls are touched')
  // the language server sends the history back; a fresh vault reads the saved file
  const history = [{ role: 'model', parts: [
    { functionCall: { id: 'call_1', name: 'view_file', args: { path: 'a', lines: [1, 2] } }, thoughtSignature: PLACEHOLDER_SIGNATURE },
    { functionCall: { name: 'list_dir', args: {} }, thoughtSignature: PLACEHOLDER_SIGNATURE },
    { functionCall: { name: 'grep', args: {} }, thoughtSignature: 'other-sig' },
  ] }]
  assert.deepEqual(new SignatureVault(file).restore(history), { restored: 1, dropped: 1 })
  assert.equal(history[0].parts[0].thoughtSignature, 'magpie-sig-1')
  assert.equal('thoughtSignature' in history[0].parts[1], false, 'a stand-in with nothing behind it is dropped, not sent to magpie')
  assert.equal(history[0].parts[2].thoughtSignature, 'other-sig', 'a signature that is not the stand-in is left alone')
})

test('SignatureVault finds a call by name and arguments when its id is gone, in any key order', () => {
  const vault = new SignatureVault(undefined)
  vault.hide([{ functionCall: { id: 'call_9', name: 'grep', args: { query: 'x', path: '.' } }, thoughtSignature: 'sig-9' }])
  const history = [{ parts: [{ functionCall: { name: 'grep', args: { path: '.', query: 'x' } }, thoughtSignature: PLACEHOLDER_SIGNATURE }] }]
  assert.deepEqual(vault.restore(history), { restored: 1, dropped: 0 })
  assert.equal(history[0].parts[0].thoughtSignature, 'sig-9')
})

test('SignatureVault keeps the latest signatures up to its limit', () => {
  const file = vaultFile()
  const vault = new SignatureVault(file, { limit: 4 })
  for (let i = 0; i < 5; i++) vault.hide([{ functionCall: { id: `c${i}`, name: 'n', args: { i } }, thoughtSignature: `s${i}` }])
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'))
  assert.equal(saved.v, 1)
  // a call is kept under two fingerprints, its id and its name with arguments
  assert.deepEqual(saved.entries.map(e => e[1]), ['s3', 's3', 's4', 's4'])
})

test('SignatureVault forgets signatures older than keepDays, and ignores a file it does not know', () => {
  const file = vaultFile()
  fs.writeFileSync(file, JSON.stringify({ v: 1, entries: [['id old', 'old-sig', Date.now() - 40 * DAY], ['id recent', 'recent-sig', Date.now() - DAY]] }))
  new SignatureVault(file, { keepDays: 30 }).hide([{ functionCall: { id: 'new', name: 'n', args: {} }, thoughtSignature: 'new-sig' }])
  const sigs = JSON.parse(fs.readFileSync(file, 'utf8')).entries.map(e => e[1])
  assert.ok(!sigs.includes('old-sig'))
  assert.ok(sigs.includes('recent-sig') && sigs.includes('new-sig'))
  fs.writeFileSync(file, JSON.stringify({ call_1: 'x' }))
  assert.equal(new SignatureVault(file).entries.size, 0)
})
