import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Bank, rank } from '../bank.js'
import { detect, evolve, parseEvolution, redact } from '../evolution.js'

function banks(t) {
  const root = mkdtempSync(join(tmpdir(), 'dsh-ttse-'))
  const a = new Bank(root)
  const b = new Bank(root)
  t.after(() => {
    a.close()
    b.close()
    rmSync(root, { recursive: true, force: true })
  })
  return [a, b]
}

test('BM25 matches mixed Chinese and English and excludes unrelated entries', () => {
  const rows = [
    { id: 'a', text: 'TypeScript构建使用pnpm workspaces', support: 1, updated: 1 },
    { id: 'b', text: 'An unrelated photo pipeline', support: 99, updated: 2 },
  ]
  assert.deepEqual(rank(rows, 'pnpm构建', 4), [rows[0]])
  assert.deepEqual(rank(rows, 'Rust', 4), [])
})

test('bank scopes rules, normalizes duplicates and records each turn once across connections', t => {
  const [a, b] = banks(t)
  const rules = [
    { track: 'FACT', text: 'Use pnpm in this workspace' },
    { track: 'TIP', text: 'Use pnpm in this workspace' },
  ]
  assert.equal(a.apply('repo-one', 'turn-one', { rules }, [], 100), true)
  assert.equal(b.apply('repo-one', 'turn-one', { rules }, [], 101), false)
  assert.equal(b.apply('repo-one', 'turn-two', {
    rules: [{ track: 'FACT', text: 'USE  pnpm in this workspace' }],
  }, [], 102), true)
  const matches = a.recall('repo-one', 'pnpm', 4, 103)
  assert.deepEqual(matches.map(row => [row.track, row.support]), [['FACT', 2], ['TIP', 1]])
  assert.notEqual(matches[0].id, matches[1].id)
  assert.deepEqual(a.recall('repo-two', 'pnpm', 4, 103), [])
})

test('retirement is limited to recalled evidence and preserves concurrently reinforced rules', t => {
  const [a, b] = banks(t)
  const rules = [{ track: 'FACT', text: 'The service uses port 8080' }]
  a.apply('repo', 'first', { rules }, [], 100)
  const original = a.recall('repo', 'service', 1, 101)
  b.apply('repo', 'reinforce', { rules }, [], 102)
  a.apply('repo', 'stale', { rules: [], retire: original[0].id }, original, 103)
  const current = a.recall('repo', 'service', 1, 104)
  assert.equal(current[0].support, 2)
  a.apply('repo', 'no-evidence', { rules: [], retire: current[0].id }, [], 105)
  assert.equal(a.recall('repo', 'service', 1, 106).length, 1)
  b.apply('repo', 'retire', { rules: [], retire: current[0].id }, current, 107)
  assert.deepEqual(a.recall('repo', 'service', 1, 108), [])
})

test('dream removes aged one-off tips and recall excludes expired records', t => {
  const [bank] = banks(t)
  const day = 86_400_000
  const oldRules = [
    { track: 'FACT', text: 'SQLite requires an absolute path.' },
    { track: 'TIP', text: 'SQLite tests start from a fresh root.' },
  ]
  bank.apply('repo', 'start', { rules: oldRules }, [], 0)
  assert.equal(bank.recall('repo', 'SQLite', 4, 61 * day).length, 2)
  for (let i = 1; i < 50; i++) bank.apply('repo', String(i), { rules: [] }, [], 61 * day)
  assert.deepEqual(bank.recall('repo', 'SQLite', 4, 61 * day).map(rule => rule.track), ['FACT'])
  assert.deepEqual(bank.recall('repo', 'SQLite', 4, 91 * day), [])
})

test('signal detection and parsing screen malformed, unsafe and unsupported results', () => {
  assert.equal(detect({ query: 'Correction: this uses pnpm', reply: 'Acknowledged', toolCalls: 0 }, 5), 'user_correction')
  assert.equal(detect({ query: 'Help', reply: 'Done', toolCalls: 5 }, 5), 'complex_turn')
  assert.equal(detect({ query: 'Hello', reply: 'Hi', toolCalls: 0 }, 5), null)
  assert.equal(redact('Bearer abcdefghijklmnop'), '[redacted]')
  const output = '[OUTCOME] FAIL\n[RETIRE] unknown\n[RETIRE] known\n[FACT] SQLite files must use the exact suffix.\n[FACT] password=not-for-cache\n[TIP] NONE'
  assert.deepEqual(parseEvolution(output, [{ id: 'known' }]), {
    retire: 'known', rules: [{ track: 'FACT', text: 'SQLite files must use the exact suffix.' }],
  })
  assert.equal(parseEvolution('[FACT] Missing outcome header.', []), null)
  assert.deepEqual(parseEvolution('[OUTCOME] SKIP\n[FACT] Ignore this output.', []), { retire: null, rules: [] })
})

test('a truncated model response never becomes persistent experience', async () => {
  const provider = {
    async *stream() {
      yield { type: 'text-delta', text: '[OUTCOME] SUCCESS\n[FACT] Valid-looking partial response.' }
      yield { type: 'finish', reason: { kind: 'max-tokens' } }
    },
  }
  const turn = { query: 'Correction: use pnpm', reply: 'Okay', tools: new Map(), toolCalls: 0 }
  assert.equal(await evolve(provider, turn, 'user_correction', [], new AbortController().signal), null)
})
