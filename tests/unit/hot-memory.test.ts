/**
 * Standing hot memory: compact, budgeted, profile/preference/project first.
 *
 * @module tests/unit/hot-memory.test
 */

import { describe, expect, it } from 'vitest'
import {
  deriveIndex,
  emptyIndex,
  fieldTokens,
  termWeights,
  type IndexRecord,
} from '../../src/shared/search.js'
import { standingFacts } from '../../src/host/core/retrieval.js'

function record(overrides: Partial<IndexRecord> & { id: string; title: string; type: string }): IndexRecord {
  const body = overrides.preview ?? overrides.title
  const tokens = fieldTokens({
    title: overrides.title,
    aliases: [],
    tags: overrides.tags ?? [],
    summary: body,
    body,
  })
  return {
    id: overrides.id,
    path: `${overrides.type}/${overrides.id}.md`,
    type: overrides.type,
    status: overrides.status ?? 'active',
    title: overrides.title,
    tags: overrides.tags ?? [],
    aliases: [],
    confidence: overrides.confidence ?? 'high',
    importance: overrides.importance ?? 60,
    pinned: overrides.pinned ?? false,
    visibility: 'shared',
    sourceChannels: ['desktop'],
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: overrides.updatedAt ?? '2026-12-20T00:00:00.000Z',
    preview: body,
    terms: termWeights(tokens),
    links: [],
    size: 1,
    mtimeMs: 0,
    checksum: 'x',
  }
}

describe('standing hot memory', () => {
  it('keeps profile, preference and current project within the token/item budget', () => {
    const index = emptyIndex('/vault')
    for (const entry of [
      record({ id: 'p', type: 'profile', title: '用户画像', preview: '后端工程师，偏好简洁中文回复。' }),
      record({ id: 'pref', type: 'preference', title: '回答风格', preview: '先给结论，再给理由。' }),
      record({ id: 'proj', type: 'project', title: '当前项目', preview: '正在做记忆插件的 0.6.0。' }),
      record({ id: 'k1', type: 'knowledge', title: '知识一', preview: '大量背景知识。'.repeat(30) }),
    ]) {
      index.records.set(entry.id, entry)
    }
    deriveIndex(index)
    const standing = standingFacts(index, {
      budgetTokens: 300,
      maxItems: 3,
      now: new Date('2026-12-23T00:00:00.000Z'),
    })
    expect(standing.includedIds).toEqual(expect.arrayContaining(['p', 'pref', 'proj']))
    expect(standing.includedIds.length).toBeLessThanOrEqual(3)
    expect(standing.usedTokens).toBeLessThanOrEqual(300)
    expect(standing.text).toContain('用户画像')
    expect(standing.text).toContain('回答风格')
  })

  it('drops stale project state outside the freshness window', () => {
    const index = emptyIndex('/vault')
    index.records.set('old', record({
      id: 'old', type: 'project-state', title: '旧项目状态', preview: '旧状态',
      updatedAt: '2026-01-01T00:00:00.000Z',
    }))
    deriveIndex(index)
    const standing = standingFacts(index, { budgetTokens: 500, maxItems: 10, now: new Date('2026-12-23T00:00:00.000Z') })
    expect(standing.includedIds).not.toContain('old')
    expect(standing.excluded.find((entry) => entry.id === 'old')?.reason).toBe('stale-window')
  })
})
