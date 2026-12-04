/**
 * The recall pipeline: lexical → seeds → one hop → RRF.
 *
 * These tests pin the two claims that make 0.5.0 worth shipping: a related memory
 * that the query never mentioned can now be found, and an unrelated one still
 * cannot. The third claim — that `legacy` is exactly the old behaviour — is what
 * makes the comparison in the Recall Lab honest.
 *
 * @module tests/unit/recall-engine.test
 */

import { describe, expect, it } from 'vitest'
import {
  deriveIndex,
  emptyIndex,
  fieldTokens,
  termWeights,
  type IndexRecord,
  type MemoryIndex,
} from '../../src/shared/search.js'
import { buildRecallPlan, isExactHit, selectSeeds, toRecallTrace } from '../../src/host/core/recall-engine.js'

function record(overrides: Partial<IndexRecord> & { id: string; title: string }): IndexRecord {
  const body = overrides.preview ?? overrides.title
  const tokens = fieldTokens({
    title: overrides.title,
    aliases: overrides.aliases ?? [],
    tags: overrides.tags ?? [],
    summary: body,
    body,
  })
  return {
    id: overrides.id,
    path: `Knowledge/${overrides.id}.md`,
    type: overrides.type ?? 'knowledge',
    status: overrides.status ?? 'active',
    title: overrides.title,
    tags: overrides.tags ?? [],
    aliases: overrides.aliases ?? [],
    confidence: overrides.confidence ?? 'high',
    importance: overrides.importance ?? 50,
    pinned: overrides.pinned ?? false,
    ...(overrides.visibility === undefined ? {} : { visibility: overrides.visibility }),
    createdAt: overrides.createdAt ?? '2026-10-01T00:00:00.000Z',
    updatedAt: overrides.updatedAt ?? '2026-10-01T00:00:00.000Z',
    preview: body,
    terms: termWeights(tokens),
    links: overrides.links ?? [],
    ...(overrides.autoLinks === undefined ? {} : { autoLinks: overrides.autoLinks }),
    ...(overrides.autoLinkReasons === undefined ? {} : { autoLinkReasons: overrides.autoLinkReasons }),
    size: 1,
    mtimeMs: 0,
    checksum: 'x',
  }
}

function indexOf(records: IndexRecord[]): MemoryIndex {
  const index = emptyIndex('/vault')
  for (const entry of records) index.records.set(entry.id, entry)
  deriveIndex(index)
  return index
}

/** A small vault where the answer is reachable only through a relation. */
function vaultWithRelation(): MemoryIndex {
  return indexOf([
    record({
      id: 'decision-markdown',
      title: 'Markdown 作为唯一事实来源',
      preview: '决定保留 Markdown 作为唯一事实来源，便于人工审阅。',
      links: ['experience-obsidian'],
      importance: 90,
    }),
    record({
      id: 'experience-obsidian',
      title: 'Obsidian 双链体验',
      preview: '双链让查找相关笔记变得自然。',
      importance: 70,
    }),
    record({
      id: 'unrelated-coffee',
      title: '咖啡偏好',
      preview: '每天早上喝一杯手冲，不加糖。',
      importance: 60,
    }),
  ])
}

describe('buildRecallPlan: strategy', () => {
  it('legacy reproduces the lexical order and never expands', () => {
    const plan = buildRecallPlan({
      index: vaultWithRelation(),
      query: 'Markdown 事实来源',
      limit: 5,
      strategy: 'legacy',
    })
    expect(plan.candidates.map((entry) => entry.hit.record.id)).toEqual(['decision-markdown'])
    const graph = plan.sources.find((source) => source.name === 'graph')
    expect(graph?.status).toBe('disabled')
    expect(plan.seeds).toEqual([])
  })

  it('hybrid reaches a related memory the query never mentioned', () => {
    const plan = buildRecallPlan({
      index: vaultWithRelation(),
      query: 'Markdown 事实来源',
      limit: 5,
      strategy: 'hybrid',
    })
    const ids = plan.candidates.map((entry) => entry.hit.record.id)
    expect(ids).toContain('decision-markdown')
    expect(ids).toContain('experience-obsidian')
    expect(ids).not.toContain('unrelated-coffee')
  })

  it('records the relation that brought the extra memory in', () => {
    const plan = buildRecallPlan({
      index: vaultWithRelation(),
      query: 'Markdown 事实来源',
      limit: 5,
      strategy: 'hybrid',
    })
    const related = plan.candidates.find((entry) => entry.hit.record.id === 'experience-obsidian')
    expect(related?.channels).toContain('graph')
    expect(related?.relation).toMatchObject({
      seedId: 'decision-markdown',
      fromId: 'decision-markdown',
      toId: 'experience-obsidian',
      kind: 'manual',
      direction: 'outgoing',
    })
  })

  it('a lexical hit stays first when it is also the seed', () => {
    const plan = buildRecallPlan({
      index: vaultWithRelation(),
      query: 'Markdown 事实来源',
      limit: 5,
      strategy: 'hybrid',
    })
    expect(plan.candidates[0]?.hit.record.id).toBe('decision-markdown')
  })

  it('does not expand when nothing matches strongly', () => {
    const plan = buildRecallPlan({
      index: vaultWithRelation(),
      query: '量子计算',
      limit: 5,
      strategy: 'hybrid',
    })
    expect(plan.candidates).toEqual([])
    expect(plan.fallback).toBe('no-strong-seed')
  })

  it('is deterministic for the same input', () => {
    const index = vaultWithRelation()
    const first = buildRecallPlan({ index, query: 'Markdown 事实来源', limit: 5, strategy: 'hybrid' })
    const second = buildRecallPlan({ index, query: 'Markdown 事实来源', limit: 5, strategy: 'hybrid' })
    expect(second.candidates.map((entry) => entry.hit.record.id)).toEqual(
      first.candidates.map((entry) => entry.hit.record.id),
    )
  })

  it('reports how many ranked candidates were cut by the limit', () => {
    const plan = buildRecallPlan({
      index: vaultWithRelation(),
      query: 'Markdown 事实来源',
      limit: 1,
      strategy: 'hybrid',
    })
    expect(plan.candidates).toHaveLength(1)
    expect(plan.omitted).toBeGreaterThanOrEqual(1)
  })
})

describe('buildRecallPlan: relevance floor', () => {
  it('drops a single-CJK-character coincidence before it can become a seed', () => {
    const index = indexOf([
      record({ id: 'coffee', title: '咖啡不加糖', preview: '喝咖啡时不加糖。' }),
    ])
    const loose = buildRecallPlan({ index, query: '明天会不会下雨', limit: 5, strategy: 'hybrid' })
    expect(loose.candidates.map((entry) => entry.hit.record.id)).toEqual(['coffee'])

    const strict = buildRecallPlan({
      index,
      query: '明天会不会下雨',
      limit: 5,
      strategy: 'hybrid',
      requireRelevance: true,
    })
    expect(strict.candidates).toEqual([])
  })
})

describe('buildRecallPlan: access scope', () => {
  it('will not expand into a memory the caller cannot read', () => {
    const index = indexOf([
      record({ id: 'a', title: '共享笔记', preview: '共享内容。', links: ['secret'], visibility: 'shared' }),
      record({ id: 'secret', title: '私密笔记', preview: '只属于桌面。', visibility: 'desktop-private' }),
    ])
    const plan = buildRecallPlan({
      index,
      query: '共享笔记',
      limit: 5,
      strategy: 'hybrid',
      visibilities: ['shared'],
    })
    expect(plan.candidates.map((entry) => entry.hit.record.id)).toEqual(['a'])
    // What crosses the wire is the trace, and it must not name the unreadable id.
    const trace = toRecallTrace(plan, {
      mode: 'preview',
      includedIds: ['a'],
      usedTokens: 10,
      budgetTokens: 600,
      id: 'trace-scope',
    })
    expect(JSON.stringify(trace)).not.toContain('secret')
  })
})

describe('selectSeeds', () => {
  it('prefers an exact title match over lexical rank', () => {
    const index = vaultWithRelation()
    // Two hits, the exact one ranked second.
    const seeds = selectSeeds(
      [
        { record: index.records.get('experience-obsidian')!, score: 10, reasons: [], matchedTerms: ['笔记'] },
        { record: index.records.get('decision-markdown')!, score: 5, reasons: [], matchedTerms: ['Markdown'] },
      ],
      'Markdown 作为唯一事实来源',
    )
    expect(seeds[0]?.id).toBe('decision-markdown')
  })

  it('never seeds from a baseline-only hit that matched no term', () => {
    const index = vaultWithRelation()
    const seeds = selectSeeds(
      [{ record: index.records.get('unrelated-coffee')!, score: 1, reasons: ['filter match'], matchedTerms: [] }],
      '咖啡',
    )
    expect(seeds).toEqual([])
  })
})

describe('isExactHit', () => {
  it('recognises an id, a title, and an alias', () => {
    const entry = record({ id: 'mem-a', title: '标题', aliases: ['别名'] })
    expect(isExactHit(entry, 'mem-a')).toBe(true)
    expect(isExactHit(entry, ' 标题 ')).toBe(true)
    expect(isExactHit(entry, '别名')).toBe(true)
    expect(isExactHit(entry, '别的')).toBe(false)
    expect(isExactHit(entry, '   ')).toBe(false)
  })
})

describe('toRecallTrace', () => {
  it('marks included ids from the render, not from the plan', () => {
    const plan = buildRecallPlan({
      index: vaultWithRelation(),
      query: 'Markdown 事实来源',
      limit: 5,
      strategy: 'hybrid',
    })
    // Pretend the budget only let the first one through.
    const first = plan.candidates[0]?.hit.record.id ?? ''
    const trace = toRecallTrace(plan, {
      mode: 'injection',
      includedIds: [first],
      usedTokens: 42,
      budgetTokens: 600,
      id: 'trace-1',
      at: '2026-12-05T00:00:00.000Z',
    })
    expect(trace.includedIds).toEqual([first])
    expect(trace.candidates.find((entry) => entry.memoryId === first)?.included).toBe(true)
    const other = trace.candidates.find((entry) => entry.memoryId !== first)
    if (other !== undefined) {
      expect(other.included).toBe(false)
      expect(other.excludedReason).toBe('token-budget')
    }
    // The trace never carries the question.
    expect(JSON.stringify(trace)).not.toContain('Markdown 事实来源')
  })
})
