/**
 * Optional local semantic channel: loopback-only, cached, and degrading.
 *
 * @module tests/unit/semantic.test
 */

import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  deriveIndex,
  emptyIndex,
  fieldTokens,
  termWeights,
  type IndexRecord,
  type MemoryIndex,
  type QueryFilters,
} from '../../src/shared/search.js'
import {
  cosineSimilarity,
  isLoopbackEndpoint,
  semanticRanking,
  type SemanticConfig,
} from '../../src/host/core/semantic.js'
import { buildRecallPlan } from '../../src/host/core/recall-engine.js'

const tempDirs: string[] = []
afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

async function cachePath(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-semantic-'))
  tempDirs.push(dir)
  return join(dir, 'embeddings.json')
}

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
    type: overrides.type ?? 'preference',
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
    preview: summary,
    terms: termWeights(tokens),
    links: overrides.links ?? [],
    size: 1,
    mtimeMs: 0,
    checksum: overrides.checksum ?? 'x',
  }
}

function indexOf(records: IndexRecord[]): MemoryIndex {
  const index = emptyIndex('/vault')
  for (const entry of records) index.records.set(entry.id, entry)
  deriveIndex(index)
  return index
}

const ENABLED: SemanticConfig = {
  enabled: true,
  endpoint: 'http://127.0.0.1:11434/api/embed',
  model: 'test-embed',
}

/** Deterministic fake embedding server: three axes keyed by content. */
function fakeFetch(calls: string[][]): typeof fetch {
  return (async (_url: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? '{}')) as { input?: string[] }
    const inputs = body.input ?? []
    calls.push(inputs)
    const embeddings = inputs.map((text) => {
      if (text.includes('饮品偏好')) return [1, 0]
      if (text.includes('茶')) return [0.95, 0.05]
      if (text.includes('咖啡')) return [0.6, 0.8]
      return [0, 1]
    })
    return new Response(JSON.stringify({ embeddings }), { status: 200, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
}

const BASE_FILTERS: QueryFilters = { statuses: ['active'] }

describe('semantic endpoint safety', () => {
  it('accepts only credential-free loopback http(s) URLs', () => {
    expect(isLoopbackEndpoint('http://127.0.0.1:11434/api/embed')).toBe(true)
    expect(isLoopbackEndpoint('http://localhost:8080/v1/embeddings')).toBe(true)
    expect(isLoopbackEndpoint('http://[::1]:11434/api/embed')).toBe(true)
    expect(isLoopbackEndpoint('https://api.openai.com/v1/embeddings')).toBe(false)
    expect(isLoopbackEndpoint('http://user:pass@127.0.0.1:11434/api/embed')).toBe(false)
    expect(isLoopbackEndpoint('file:///tmp/embed')).toBe(false)
    expect(isLoopbackEndpoint('not a url')).toBe(false)
  })

  it('cosine similarity handles orthogonal, identical and malformed vectors', () => {
    expect(cosineSimilarity([1, 0], [1, 0])).toBeCloseTo(1)
    expect(cosineSimilarity([1, 0], [0, 1])).toBe(0)
    expect(cosineSimilarity([1, 0], [1])).toBe(0)
    expect(cosineSimilarity([], [])).toBe(0)
  })
})

describe('semanticRanking', () => {
  const index = indexOf([
    record({ id: 'tea', title: '喜欢绿茶', visibility: 'shared', checksum: 'c1' }),
    record({ id: 'coffee', title: '喜欢咖啡', visibility: 'shared', checksum: 'c2' }),
    record({ id: 'car', title: '通勤开车', visibility: 'shared', checksum: 'c3' }),
  ])

  it('stays disabled when off and never calls the provider', async () => {
    let called = false
    const result = await semanticRanking({
      index,
      query: '饮品偏好',
      config: { ...ENABLED, enabled: false },
      cachePath: await cachePath(),
      filters: BASE_FILTERS,
      limit: 5,
      fetchImpl: (async () => {
        called = true
        return new Response('{}')
      }) as typeof fetch,
    })
    expect(result.status).toBe('disabled')
    expect(result.ids).toEqual([])
    expect(called).toBe(false)
  })

  it('reports unavailable for a non-loopback endpoint without sending anything', async () => {
    let called = false
    const result = await semanticRanking({
      index,
      query: '饮品偏好',
      config: { ...ENABLED, endpoint: 'https://example.com/v1/embeddings' },
      cachePath: await cachePath(),
      filters: BASE_FILTERS,
      limit: 5,
      fetchImpl: (async () => {
        called = true
        return new Response('{}')
      }) as typeof fetch,
    })
    expect(result.status).toBe('unavailable')
    expect(result.reason).toBe('not-configured')
    expect(called).toBe(false)
  })

  it('embeds, ranks by cosine, caches by checksum and re-embeds only changes', async () => {
    const path = await cachePath()
    const calls: string[][] = []
    const first = await semanticRanking({
      index,
      query: '饮品偏好',
      config: ENABLED,
      cachePath: path,
      filters: BASE_FILTERS,
      limit: 5,
      fetchImpl: fakeFetch(calls),
    })
    expect(first.status).toBe('used')
    expect(first.ids).toEqual(['tea', 'coffee'])
    // One batch of three documents, then the query.
    expect(calls.map((batch) => batch.length)).toEqual([3, 1])

    const cached = JSON.parse(await readFile(path, 'utf8')) as { entries: Record<string, unknown> }
    expect(Object.keys(cached.entries).sort()).toEqual(['car', 'coffee', 'tea'])

    // Second run: unchanged notes are not re-embedded, only the query.
    calls.length = 0
    await semanticRanking({
      index,
      query: '饮品偏好',
      config: ENABLED,
      cachePath: path,
      filters: BASE_FILTERS,
      limit: 5,
      fetchImpl: fakeFetch(calls),
    })
    expect(calls.map((batch) => batch.length)).toEqual([1])

    // Editing one note re-embeds only that note.
    const edited = indexOf([
      record({ id: 'tea', title: '喜欢绿茶', visibility: 'shared', checksum: 'c1-changed' }),
      record({ id: 'coffee', title: '喜欢咖啡', visibility: 'shared', checksum: 'c2' }),
      record({ id: 'car', title: '通勤开车', visibility: 'shared', checksum: 'c3' }),
    ])
    calls.length = 0
    await semanticRanking({
      index: edited,
      query: '饮品偏好',
      config: ENABLED,
      cachePath: path,
      filters: BASE_FILTERS,
      limit: 5,
      fetchImpl: fakeFetch(calls),
    })
    expect(calls.map((batch) => batch.length)).toEqual([1, 1])
  })

  it('never ranks a record outside the caller read scope', async () => {
    const scoped = indexOf([
      record({ id: 'tea', title: '喜欢绿茶', visibility: 'wechat-private', checksum: 'c1' }),
      record({ id: 'coffee', title: '喜欢咖啡', visibility: 'shared', checksum: 'c2' }),
    ])
    const result = await semanticRanking({
      index: scoped,
      query: '饮品偏好',
      config: ENABLED,
      cachePath: await cachePath(),
      filters: { statuses: ['active'], visibilities: ['shared'] },
      limit: 5,
      fetchImpl: fakeFetch([]),
    })
    expect(result.ids).toEqual(['coffee'])
  })

  it('degrades to failed/timeout without throwing when the provider is down', async () => {
    const down = await semanticRanking({
      index,
      query: '饮品偏好',
      config: ENABLED,
      cachePath: await cachePath(),
      filters: BASE_FILTERS,
      limit: 5,
      fetchImpl: (async () => {
        throw new TypeError('connect ECONNREFUSED')
      }) as typeof fetch,
    })
    expect(down.status).toBe('unavailable')
    expect(down.ids).toEqual([])

    const badStatus = await semanticRanking({
      index,
      query: '饮品偏好',
      config: ENABLED,
      cachePath: await cachePath(),
      filters: BASE_FILTERS,
      limit: 5,
      fetchImpl: (async () => new Response('nope', { status: 503 })) as typeof fetch,
    })
    expect(badStatus.status).toBe('failed')
  })
})

describe('recall engine semantic channel', () => {
  it('fuses semantic candidates by rank under hybrid and ignores them under legacy', () => {
    const index = indexOf([
      record({ id: 'a', title: 'A' }),
      record({ id: 'b', title: 'B' }),
    ])
    const semantic = { ids: ['b', 'a'], status: 'used' as const, elapsedMs: 2 }
    const hybrid = buildRecallPlan({ index, query: 'unmatched-query', limit: 5, strategy: 'hybrid', semantic })
    expect(hybrid.candidates.map((candidate) => candidate.hit.record.id)).toContain('b')
    const b = hybrid.candidates.find((candidate) => candidate.hit.record.id === 'b')
    expect(b?.channels).toContain('semantic')
    expect(b?.semanticRank).toBe(1)
    expect(hybrid.sources.find((source) => source.name === 'semantic')?.status).toBe('used')

    const legacy = buildRecallPlan({ index, query: 'unmatched-query', limit: 5, strategy: 'legacy', semantic })
    expect(legacy.candidates).toEqual([])
    expect(legacy.sources.find((source) => source.name === 'semantic')?.status).toBe('disabled')
  })

  it('keeps the semantic source status visible when the provider failed', () => {
    const index = indexOf([record({ id: 'a', title: 'A' })])
    const plan = buildRecallPlan({
      index,
      query: 'A',
      limit: 5,
      strategy: 'hybrid',
      semantic: { ids: [], status: 'failed', elapsedMs: 9 },
    })
    const source = plan.sources.find((entry) => entry.name === 'semantic')
    expect(source?.status).toBe('failed')
    expect(source?.candidateCount).toBe(0)
  })
})
