/**
 * Graph recall: the second channel, and the rules that keep it honest.
 *
 * The graph is only allowed to *navigate*. Everything here is about the limits:
 * one hop, three seeds, three neighbours, eight candidates; manual edges before
 * inferred ones; inferred edges only when they stored a reason; and both ends of
 * every edge checked against the caller's read scope.
 *
 * @module tests/unit/graph-recall.test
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
import {
  buildRecallEdges,
  expandGraphRecall,
  GRAPH_RECALL_MAX_CANDIDATES,
  type GraphSeed,
} from '../../src/shared/graph-recall.js'

function record(overrides: Partial<IndexRecord> & { id: string; title: string }): IndexRecord {
  const summary = overrides.preview ?? overrides.title
  const tokens = fieldTokens({
    title: overrides.title,
    aliases: overrides.aliases ?? [],
    tags: overrides.tags ?? [],
    summary,
    body: summary,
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
    ...(overrides.project === undefined ? {} : { project: overrides.project }),
    createdAt: overrides.createdAt ?? '2026-10-01T00:00:00.000Z',
    updatedAt: overrides.updatedAt ?? '2026-10-01T00:00:00.000Z',
    preview: summary,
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

const seed = (id: string, rank = 1): GraphSeed => ({ id, rank, reasons: ['关键词匹配：测试'] })

describe('buildRecallEdges', () => {
  it('keeps manual links and automatic links that stored a reason', () => {
    const index = indexOf([
      record({ id: 'a', title: 'A', links: ['B', 'C'], autoLinks: ['C'], autoLinkReasons: { C: '共享标签：记忆' } }),
      record({ id: 'b', title: 'B' }),
      record({ id: 'c', title: 'C' }),
    ])
    const edges = buildRecallEdges(index)
    expect(edges).toContainEqual({ fromId: 'a', toId: 'b', kind: 'manual' })
    expect(edges).toContainEqual({ fromId: 'a', toId: 'c', kind: 'auto', reason: '共享标签：记忆' })
  })

  it('drops an automatic link with no reason: an unexplained inference is not evidence', () => {
    const index = indexOf([
      record({ id: 'a', title: 'A', links: ['B'], autoLinks: ['B'] }),
      record({ id: 'b', title: 'B' }),
    ])
    expect(buildRecallEdges(index)).toEqual([])
  })

  it('a manual link wins over an automatic link to the same memory', () => {
    const index = indexOf([
      record({
        id: 'a',
        title: 'A',
        // The user wrote [[B]]; the plugin also inferred B and recorded a reason.
        links: ['B', 'b'],
        autoLinks: ['b'],
        autoLinkReasons: { b: '内容相近' },
      }),
      record({ id: 'b', title: 'B' }),
    ])
    const edges = buildRecallEdges(index)
    expect(edges).toHaveLength(1)
    expect(edges[0]?.kind).toBe('manual')
  })

  it('shared tags alone never create an edge', () => {
    const index = indexOf([
      record({ id: 'a', title: 'A', tags: ['记忆', '设计'] }),
      record({ id: 'b', title: 'B', tags: ['记忆', '设计'] }),
    ])
    expect(buildRecallEdges(index)).toEqual([])
  })

  it('an edge with an unreadable endpoint does not exist for this caller', () => {
    const index = indexOf([
      record({ id: 'a', title: 'A', visibility: 'shared', links: ['B'] }),
      record({ id: 'b', title: 'B', visibility: 'qq-private' }),
    ])
    expect(buildRecallEdges(index, ['shared', 'desktop-private'])).toEqual([])
    expect(buildRecallEdges(index, ['shared', 'qq-private'])).toHaveLength(1)
    // No scope filter means vault browsing, where everything is readable.
    expect(buildRecallEdges(index)).toHaveLength(1)
  })

  it('records the edge even when the two endpoints have different read scopes', () => {
    const index = indexOf([
      record({ id: 'a', title: 'A', visibility: 'shared', links: ['B'] }),
      record({ id: 'b', title: 'B', visibility: 'desktop-private' }),
    ])
    // Both are readable by a desktop session; the values need not be equal.
    expect(buildRecallEdges(index, ['shared', 'desktop-private'])).toHaveLength(1)
  })
})

describe('expandGraphRecall', () => {
  it('never lets a relation widen a project-scoped query', () => {
    // A seed inside the requested project points at a note in another one. The
    // lexical channel respects the filter; the graph channel must too, or a
    // scoped recall answers with a project the caller never asked about.
    const index = indexOf([
      record({ id: 'app', title: '应用项目进度', links: ['other'], project: 'D:/work/app' }),
      record({ id: 'other', title: '其他项目进度', project: 'D:/work/other' }),
      record({ id: 'global', title: '全局事实' }),
    ])

    const unscoped = expandGraphRecall({ index, seeds: [seed('app')] })
    expect(unscoped.map((entry) => entry.id)).toEqual(['other'])

    const scoped = expandGraphRecall({
      index,
      seeds: [seed('app')],
      filters: { project: 'D:/work/app' },
    })
    expect(scoped.map((entry) => entry.id)).toEqual([])

    // Global notes stay eligible: an absent project means "applies everywhere".
    const withGlobal = indexOf([
      record({ id: 'app', title: '应用项目进度', links: ['global'], project: 'D:/work/app' }),
      record({ id: 'global', title: '全局事实' }),
    ])
    expect(
      expandGraphRecall({
        index: withGlobal,
        seeds: [seed('app')],
        filters: { project: 'D:/work/app' },
      }).map((entry) => entry.id),
    ).toEqual(['global'])
  })

  it('expands exactly one hop and stops there', () => {
    const index = indexOf([
      record({ id: 'seed', title: '种子', links: ['next'] }),
      record({ id: 'next', title: '邻居', links: ['far'] }),
      record({ id: 'far', title: '两跳之外' }),
    ])
    const candidates = expandGraphRecall({ index, seeds: [seed('seed')] })
    expect(candidates.map((entry) => entry.id)).toEqual(['next'])
  })

  it('finds a backlink and keeps the original direction', () => {
    const index = indexOf([
      record({ id: 'seed', title: '种子' }),
      record({ id: 'other', title: '上游', links: ['seed'] }),
    ])
    const [candidate] = expandGraphRecall({ index, seeds: [seed('seed')] })
    expect(candidate?.id).toBe('other')
    expect(candidate?.traversals[0]).toMatchObject({
      fromId: 'other',
      toId: 'seed',
      direction: 'incoming',
      kind: 'manual',
    })
  })

  it('never returns a seed as its own neighbour', () => {
    const index = indexOf([
      record({ id: 'a', title: 'A', links: ['b'] }),
      record({ id: 'b', title: 'B', links: ['a'] }),
    ])
    const candidates = expandGraphRecall({ index, seeds: [seed('a')] })
    expect(candidates.map((entry) => entry.id)).toEqual(['b'])
  })

  it('caps neighbours per seed and prefers manual edges', () => {
    const index = indexOf([
      record({
        id: 'a',
        title: 'A',
        links: ['auto1', 'auto2', 'auto3', 'manual1', 'manual2'],
        autoLinks: ['auto1', 'auto2', 'auto3'],
        autoLinkReasons: { auto1: '理由一', auto2: '理由二', auto3: '理由三' },
      }),
      record({ id: 'auto1', title: 'A1' }),
      record({ id: 'auto2', title: 'A2' }),
      record({ id: 'auto3', title: 'A3' }),
      record({ id: 'manual1', title: 'M1' }),
      record({ id: 'manual2', title: 'M2' }),
    ])
    const candidates = expandGraphRecall({ index, seeds: [seed('a')], maxNeighborsPerSeed: 3 })
    expect(candidates).toHaveLength(3)
    // Two manual edges exist, so both make the cut before any inferred one.
    const kinds = candidates.flatMap((entry) => entry.traversals.map((traversal) => traversal.kind))
    expect(kinds.filter((kind) => kind === 'manual')).toHaveLength(2)
    expect(kinds.filter((kind) => kind === 'auto')).toHaveLength(1)
    const ids = candidates.map((entry) => entry.id)
    expect(ids).toContain('manual1')
    expect(ids).toContain('manual2')
  })

  it('caps the number of seeds it will use', () => {
    const index = indexOf([
      record({ id: 's1', title: 'S1', links: ['n1'] }),
      record({ id: 's2', title: 'S2', links: ['n2'] }),
      record({ id: 's3', title: 'S3', links: ['n3'] }),
      record({ id: 's4', title: 'S4', links: ['n4'] }),
      record({ id: 'n1', title: 'N1' }),
      record({ id: 'n2', title: 'N2' }),
      record({ id: 'n3', title: 'N3' }),
      record({ id: 'n4', title: 'N4' }),
    ])
    const candidates = expandGraphRecall({
      index,
      seeds: [seed('s1', 1), seed('s2', 2), seed('s3', 3), seed('s4', 4)],
    })
    expect(candidates.map((entry) => entry.id).sort()).toEqual(['n1', 'n2', 'n3'])
  })

  it('caps the total candidates', () => {
    const records: IndexRecord[] = [record({ id: 'a', title: 'A' })]
    const links: string[] = []
    for (let i = 0; i < 20; i += 1) {
      links.push(`n${String(i)}`)
      records.push(record({ id: `n${String(i)}`, title: `N${String(i)}` }))
    }
    records[0] = record({ id: 'a', title: 'A', links })
    const index = indexOf(records)
    const candidates = expandGraphRecall({ index, seeds: [seed('a')], maxNeighborsPerSeed: 20 })
    expect(candidates.length).toBe(GRAPH_RECALL_MAX_CANDIDATES)
  })

  it('injection mode never walks through a retired memory', () => {
    const index = indexOf([
      record({ id: 'a', title: 'A', links: ['retired'] }),
      record({ id: 'retired', title: '已归档', status: 'archived', links: ['live'] }),
      record({ id: 'live', title: '仍有效' }),
    ])
    const strict = expandGraphRecall({ index, seeds: [seed('a')], activeOnly: true })
    expect(strict.map((entry) => entry.id)).toEqual([])
    // Without the restriction the retired node is still a legitimate neighbour…
    const loose = expandGraphRecall({ index, seeds: [seed('a')] })
    expect(loose.map((entry) => entry.id)).toEqual(['retired'])
  })

  it('merges evidence when two seeds reach the same candidate, counting each edge once', () => {
    const index = indexOf([
      record({ id: 's1', title: 'S1', links: ['shared'] }),
      record({ id: 's2', title: 'S2', links: ['shared'] }),
      record({ id: 'shared', title: '共同邻居' }),
    ])
    const candidates = expandGraphRecall({ index, seeds: [seed('s1', 1), seed('s2', 2)] })
    expect(candidates).toHaveLength(1)
    expect(candidates[0]?.traversals).toHaveLength(2)
    // 1/(1+1) + 1/(2+1) = 0.833
    expect(candidates[0]?.contribution).toBe(0.833)
  })

  it('is deterministic for the same input', () => {
    const index = indexOf([
      record({ id: 'a', title: 'A', links: ['x', 'y', 'z'] }),
      record({ id: 'x', title: 'X' }),
      record({ id: 'y', title: 'Y' }),
      record({ id: 'z', title: 'Z' }),
    ])
    const first = expandGraphRecall({ index, seeds: [seed('a')] })
    const second = expandGraphRecall({ index, seeds: [seed('a')] })
    expect(second).toEqual(first)
  })

  it('returns nothing when there are no seeds', () => {
    const index = indexOf([record({ id: 'a', title: 'A', links: ['b'] }), record({ id: 'b', title: 'B' })])
    expect(expandGraphRecall({ index, seeds: [] })).toEqual([])
  })
})
