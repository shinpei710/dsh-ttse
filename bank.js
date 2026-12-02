// SPDX-License-Identifier: Apache-2.0
// Copyright (c) Huawei Technologies Co., Ltd. 2026. All rights reserved.
// Adapted from openJiuwen TTSE index.py, stores.py and dream.py for DSH.

import { createHash } from 'node:crypto'
import { chmodSync, closeSync, mkdirSync, openSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const day = 86_400_000
const maxEntriesPerTrack = 250

function normalize(text) {
  return text.normalize('NFKC').toLowerCase().replace(/\s+/gu, ' ').trim()
}

function identifier(text) {
  return createHash('sha256').update(text).digest('hex').slice(0, 24)
}

function tokens(text) {
  const parts = normalize(text).match(/\p{Script=Han}+|(?:(?!\p{Script=Han})[\p{L}\p{N}_-])+/gu) ?? []
  return parts.flatMap(part => {
    if (!/^\p{Script=Han}/u.test(part)) return part.split(/[-_]+/u).filter(Boolean)
    const chars = [...part]
    return chars.flatMap((char, index) => index + 1 < chars.length ? [char, char + chars[index + 1]] : [char])
  })
}

// Okapi BM25, calculated on demand over one bounded workspace and track.
export function rank(rows, query, limit) {
  const terms = new Set(tokens(query))
  const documents = rows.map(row => {
    const words = tokens(row.text)
    const counts = new Map()
    for (const word of words) counts.set(word, (counts.get(word) ?? 0) + 1)
    return { row, counts, size: words.length }
  })
  const length = documents.reduce((sum, doc) => sum + doc.size, 0)
  if (!length || !terms.size) return []
  const average = length / documents.length
  const idf = new Map([...terms].map(term => {
    const frequency = documents.filter(doc => doc.counts.has(term)).length
    return [term, Math.log1p((documents.length - frequency + 0.5) / (frequency + 0.5))]
  }))
  return documents
    .map(({ row, counts, size }) => {
      const penalty = 1.2 * (0.25 + 0.75 * size / average)
      let score = 0
      for (const [term, weight] of idf) {
        const frequency = counts.get(term) ?? 0
        score += weight * (frequency * 2.2) / (frequency + penalty)
      }
      return { row, score }
    })
    .filter(item => item.score > 0)
    .sort((left, right) => right.score - left.score || right.row.support - left.row.support
      || right.row.updated - left.row.updated || left.row.id.localeCompare(right.row.id))
    .slice(0, limit)
    .map(({ row }) => row)
}

export function workspaceKey(workspace) {
  return identifier(workspace)
}

export class Bank {
  constructor(directory) {
    mkdirSync(directory, { recursive: true, mode: 0o700 })
    const path = join(directory, 'bank.sqlite3')
    closeSync(openSync(path, 'a', 0o600))
    if (process.platform !== 'win32') chmodSync(path, 0o600)
    this.db = new DatabaseSync(path)
    try {
      this.db.exec(`
        PRAGMA busy_timeout = 2000;
        CREATE TABLE IF NOT EXISTS rules (
          workspace TEXT NOT NULL, track TEXT NOT NULL CHECK(track IN ('FACT', 'TIP')),
          id TEXT NOT NULL, text TEXT NOT NULL, support INTEGER NOT NULL,
          updated INTEGER NOT NULL, PRIMARY KEY (workspace, track, id)
        ) STRICT;
        CREATE TABLE IF NOT EXISTS learned_turns (
          workspace TEXT NOT NULL, id TEXT NOT NULL, learned_at INTEGER NOT NULL,
          PRIMARY KEY (workspace, id)
        ) STRICT;
        CREATE TABLE IF NOT EXISTS maintenance (
          workspace TEXT PRIMARY KEY, runs INTEGER NOT NULL, last_dream INTEGER NOT NULL
        ) STRICT;
      `)
    } catch (error) {
      this.db.close()
      throw error
    }
  }

  close() {
    this.db.close()
  }

  recall(workspace, query, limit, now = Date.now()) {
    const find = this.db.prepare(`
      SELECT id, track, text, support, updated FROM rules
      WHERE workspace = ? AND track = ? AND updated >= ?
    `)
    return ['FACT', 'TIP'].flatMap(track => rank(find.all(workspace, track, now - 90 * day), query, limit))
  }

  hasLearned(workspace, turn) {
    return Boolean(this.db.prepare('SELECT 1 FROM learned_turns WHERE workspace = ? AND id = ?')
      .get(workspace, turn))
  }

  apply(workspace, turn, result, recalled, now = Date.now()) {
    const db = this.db
    db.exec('BEGIN IMMEDIATE')
    try {
      const receipt = db.prepare('INSERT OR IGNORE INTO learned_turns VALUES (?, ?, ?)').run(workspace, turn, now)
      if (receipt.changes === 0) {
        db.exec('COMMIT')
        return false
      }

      const retired = recalled.find(rule => rule.id === result.retire)
      if (retired) {
        // A slower request must not retire a rule a concurrent turn already reinforced.
        db.prepare('DELETE FROM rules WHERE workspace = ? AND track = ? AND id = ? AND updated = ? AND support = ?')
          .run(workspace, retired.track, retired.id, retired.updated, retired.support)
      }

      const write = db.prepare(`
        INSERT INTO rules VALUES (?, ?, ?, ?, 1, ?)
        ON CONFLICT (workspace, track, id)
        DO UPDATE SET support = support + 1, updated = MAX(updated, excluded.updated)
      `)
      for (const rule of result.rules) {
        write.run(workspace, rule.track, identifier(rule.track + ':' + normalize(rule.text)), rule.text, now)
      }

      const cap = db.prepare(`
        DELETE FROM rules WHERE workspace = ? AND track = ? AND id IN (
          SELECT id FROM rules WHERE workspace = ? AND track = ?
          ORDER BY updated DESC, support DESC, id LIMIT -1 OFFSET ?
        )
      `)
      for (const track of ['FACT', 'TIP']) cap.run(workspace, track, workspace, track, maxEntriesPerTrack)
      this.dream(workspace, now)
      db.exec('COMMIT')
      return true
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }

  dream(workspace, now) {
    const db = this.db
    const schedule = db.prepare(`
      INSERT INTO maintenance VALUES (?, 1, ?)
      ON CONFLICT(workspace) DO UPDATE SET runs = runs + 1
      RETURNING runs, last_dream
    `).get(workspace, now)
    if (schedule.runs < 50 || now - schedule.last_dream < day) return
    db.prepare(`
      DELETE FROM rules WHERE workspace = ? AND (
        updated < ? OR (track = 'TIP' AND support = 1 AND updated < ?)
      )
    `).run(workspace, now - 90 * day, now - 60 * day)
    db.prepare('DELETE FROM learned_turns WHERE workspace = ? AND learned_at < ?').run(workspace, now - 90 * day)
    db.prepare('UPDATE maintenance SET runs = 0, last_dream = ? WHERE workspace = ?').run(now, workspace)
  }
}
