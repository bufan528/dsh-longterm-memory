/**
 * Benchmark-only in-memory fixture.
 *
 * Kept as a separate module so the production renderer can be exercised in a
 * unit test without importing the benchmark's CLI and filesystem harness.
 */

const TOPICS = ['工作流', '检索', '索引', '插件', '笔记', '部署', '测试', '性能']

/**
 * One deterministic memory in the exact shape `MemoryService.save()` produces.
 */
import { DEFAULT_VISIBILITY, FRONTMATTER_SCHEMA_VERSION, MEMORY_TYPES, TYPE_DESCRIPTORS } from '../lib/shared/types.js'

export function makeBenchmarkMemory(index, rng) {
  const type = MEMORY_TYPES[index % MEMORY_TYPES.length]
  const defaultTag = TYPE_DESCRIPTORS[type].defaultTag
  const status = index % 10 === 0 ? 'archived' : 'active'
  const id = `mem_20260101t000000_${(0x10000000 + index).toString(16).padStart(8, '0')}`
  const at = new Date(Date.UTC(2026, 0, 1, 0, 0, 0) + index * 60_000).toISOString()
  const topic = TOPICS[index % TOPICS.length]
  const hasKeyword = rng() < 0.2
  const detail = ['已记录固定模板内容，用于索引基准测试。', '内容保持稳定，便于重复测量。', '来源为合成的确定性数据。'][
    index % 3
  ]
  const summary = `第 ${String(index).padStart(4, '0')} 条长期记忆，主题「${topic}」。${detail}${hasKeyword ? '关键词：关键词。' : `主题词：${topic}。`}`
  return {
    id,
    type,
    status,
    createdAt: at,
    updatedAt: at,
    title: `记忆条目-${String(index).padStart(4, '0')}-${topic}`,
    tags: ['bench', defaultTag, `topic-${index % 8}`],
    aliases: [],
    confidence: ['high', 'medium', 'high'][index % 3],
    importance: 40 + Math.floor(rng() * 56),
    pinned: index % 50 === 0,
    sourceSessions: [],
    sourceChannels: [],
    visibility: DEFAULT_VISIBILITY,
    supersedes: [],
    conflictsWith: [],
    evidence: '',
    schemaVersion: FRONTMATTER_SCHEMA_VERSION,
    summary,
    sections: [],
    related: [],
  }
}

