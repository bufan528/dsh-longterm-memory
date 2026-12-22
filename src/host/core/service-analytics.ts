/**
 * Pure analytics, journal grouping, and health scan helpers for `MemoryService`.
 *
 * @module dsh-longterm-memory/host/core/service-analytics
 */

import type { JournalChangeSet, JournalEntry, MemoryCandidate } from '../../shared/types.js'
import type { OverviewResponse, WireHit } from '../../shared/protocol.js'
import type { IndexRecord } from '../../shared/search.js'
import { comparisonTerms, overlapCoefficient } from './engine.js'

/** Group adjacent journal rows that were emitted by the same operation. */
export function groupJournalChangeSets(rows: readonly JournalEntry[]): JournalChangeSet[] {
  const groups: JournalChangeSet[] = []
  const sameInstant = (left: string, right: string): boolean => {
    const a = Date.parse(left)
    const b = Date.parse(right)
    return Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= 1500
  }
  for (const row of rows) {
    const previous = groups[groups.length - 1]
    const related = row.related ?? []
    if (
      previous !== undefined
      && sameInstant(previous.at, row.at)
      && (previous.source ?? '') === (row.source ?? '')
      && (previous.id === row.id || previous.relatedIds.includes(row.id) || related.includes(previous.id))
    ) {
      previous.entries.push(row)
      previous.relatedIds = [...new Set([...previous.relatedIds, ...related, row.id])].filter((value) => value !== previous.id)
      previous.ops = [...new Set([...previous.ops, row.op])]
      continue
    }
    groups.push({
      key: row.at + ':' + row.id + ':' + row.op,
      at: row.at,
      ops: [row.op],
      id: row.id,
      relatedIds: [...new Set(related)],
      reason: row.reason,
      ...(row.source === undefined ? {} : { source: row.source }),
      entries: [row],
    })
  }
  return groups
}

export function wrapHit(record: IndexRecord): WireHit {
  return { record, score: 0, reasons: [], matchedTerms: [] }
}

/** Distinct recorded project scopes, with bounded counts for the search facets. */
export function projectCounts(records: readonly IndexRecord[]): { project: string; active: number; total: number }[] {
  const counts = new Map<string, { active: number; total: number }>()
  for (const record of records) {
    const project = record.project?.trim()
    if (project === undefined || project.length === 0) continue
    const current = counts.get(project) ?? { active: 0, total: 0 }
    current.total += 1
    if (record.status === 'active') current.active += 1
    counts.set(project, current)
  }
  return [...counts.entries()]
    .map(([project, value]) => ({ project, ...value }))
    .sort((left, right) => (right.active - left.active) || left.project.localeCompare(right.project))
    .slice(0, 40)
}

const HEALTH_STALE_DAYS = 90
const HEALTH_SIMILARITY = 0.72
const HEALTH_MAX_ITEMS = 12

/** Advisory health scan. Pure, bounded, and never mutates a memory. */
export function healthFromRecords(records: readonly IndexRecord[], now = Date.now()): OverviewResponse['health'] {
  const active = records.filter((record) => record.status === 'active')
  const stale = active.filter((record) => {
    const updated = Date.parse(record.updatedAt)
    return Number.isFinite(updated) && now - updated >= HEALTH_STALE_DAYS * 86_400_000
  })
    .sort((a, b) => Date.parse(a.updatedAt) - Date.parse(b.updatedAt))
    .slice(0, HEALTH_MAX_ITEMS)
    .map(wrapHit)

  const similar: OverviewResponse['health']['similar'] = []
  for (let leftIndex = 0; leftIndex < active.length; leftIndex += 1) {
    const left = active[leftIndex]!
    const leftTerms = comparisonTerms(left.title + '\n' + left.preview)
    if (leftTerms.size === 0) continue
    for (let rightIndex = leftIndex + 1; rightIndex < active.length; rightIndex += 1) {
      const right = active[rightIndex]!
      if (left.type !== right.type) continue
      const rightTerms = comparisonTerms(right.title + '\n' + right.preview)
      const similarity = overlapCoefficient(leftTerms, rightTerms)
      if (similarity < HEALTH_SIMILARITY) continue
      similar.push({
        left: wrapHit(left),
        right: wrapHit(right),
        similarity: Math.round(similarity * 100) / 100,
        reason: '标题/摘要关键词重合 ' + String(Math.round(similarity * 100)) + '%',
      })
    }
  }
  similar.sort((a, b) => b.similarity - a.similarity)
  return { stale, similar: similar.slice(0, HEALTH_MAX_ITEMS) }
}

/**
 * Whether two candidates are about the same subject.
 *
 * Used for two things: not stacking duplicate Inbox entries across repeated
 * turns, and preferring a model candidate over the rule candidate that found the
 * same fact. Same type plus a high topical overlap is the signal.
 */
export function sameCandidateSubject(a: MemoryCandidate, b: MemoryCandidate): boolean {
  if (a.type !== b.type) return false
  const left = comparisonTerms(`${a.title}\n${a.summary}`)
  const right = comparisonTerms(`${b.title}\n${b.summary}`)
  return overlapCoefficient(left, right) >= 0.7
}
