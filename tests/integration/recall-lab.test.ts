/**
 * Recall Lab end to end: real Markdown, real links, real RPC-shaped results.
 *
 * The unit tests pin the pure pipeline; this file pins the claim that matters to a
 * user — that a memory which only a relation connects to actually reaches the
 * model, that the trace agrees with what was injected, and that a private
 * neighbour stays out of both.
 *
 * @module tests/integration/recall-lab.test.ts
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { writeFile } from 'node:fs/promises'
import { join, sep } from 'node:path'
import { cleanup, makeTempRoot } from '../helpers.js'
import { MemoryService } from '../../src/host/core/service.js'
import { buildToolDefinitions } from '../../src/host/dsh/tools.js'
import type { VaultDiscovery } from '../../src/shared/types.js'

let root: string
let vault: string
let service: MemoryService

function discoveryFor(path: string): VaultDiscovery {
  return {
    environment: 'desktop',
    filesystem: true,
    obsidian: { detected: false, configPath: null, vaults: [] },
    current: null,
    candidates: [path],
    needsChoice: false,
    rationale: 'test',
    warnings: [],
  }
}

beforeEach(async () => {
  root = await makeTempRoot('recall-lab')
  vault = join(root, 'DSH Memory')
  service = new MemoryService({ configuredVaultPath: vault, discoveryProvider: async () => discoveryFor(vault) })
  await service.initialize(vault)
})

afterEach(async () => {
  await cleanup(root)
})

/**
 * Edit a memory the way a person would: read the file, add a manual wikilink,
 * write it back. `save()` regenerates the note and rewrites the generated block,
 * which would also put the other title into the *linked* note's body — and then
 * lexical search would find it, hiding whether the graph channel did any work.
 */
async function appendLink(id: string, target: string): Promise<void> {
  const raw = await service.readRaw(id)
  const absolute = join(vault, raw.relativePath.split('/').join(sep))
  await writeFile(absolute, `${raw.content.trimEnd()}\n\n参见 [[${target}]]。\n`, 'utf8')
}

/** Seed: the decision links to an experience note that shares no query terms. */
async function seedLinkedPair(): Promise<{ decision: string; experience: string }> {
  const experience = await service.save({
    type: 'experience',
    title: '手写笔记的聚拢效应',
    summary: '把相关条目放在一起，翻找时自然形成上下文。',
    tags: ['经验'],
    confidence: 'high',
    importance: 70,
  })
  const decision = await service.save({
    type: 'decision',
    title: 'Markdown 唯一事实来源',
    summary: '决定只保留 Markdown 作为事实来源，索引全部可重建。',
    tags: ['决策'],
    confidence: 'high',
    importance: 88,
  })
  await appendLink(decision.id, '手写笔记的聚拢效应')
  await service.rebuildIndex()
  return { decision: decision.id, experience: experience.id }
}

describe('hybrid recall reaches a memory through a real link', () => {
  it('legacy finds only the seed; hybrid also finds the linked note', async () => {
    const pair = await seedLinkedPair()

    const legacy = service.recall('Markdown 唯一事实来源', { mode: 'injection', strategy: 'legacy' })
    expect(legacy.includedIds).toEqual([pair.decision])

    const hybrid = service.recall('Markdown 唯一事实来源', { mode: 'injection', strategy: 'hybrid' })
    expect(hybrid.includedIds).toContain(pair.decision)
    expect(hybrid.includedIds).toContain(pair.experience)
    // The lexical hit stays ahead of the memory it links to.
    expect(hybrid.includedIds[0]).toBe(pair.decision)
  })

  it('the injected block names the linked memory, so the model can use it', async () => {
    await seedLinkedPair()
    const hybrid = await service.recallForInjection('Markdown 唯一事实来源')
    expect(hybrid.text).toContain('手写笔记的聚拢效应')
  })

  it('a private neighbour never reaches a scope that cannot read it', async () => {
    const secret = await service.save({
      type: 'knowledge',
      title: '桌面私密线索',
      summary: '只有桌面会话能读到的内容。',
      tags: ['私密'],
      confidence: 'high',
      importance: 60,
      visibility: 'desktop-private',
    })
    await service.save({
      type: 'decision',
      title: '共享决策',
      summary: '共享决策，参见 [[桌面私密线索]]。',
      tags: ['决策'],
      confidence: 'high',
      importance: 80,
      visibility: 'shared',
    })
    await service.rebuildIndex()

    const sharedOnly = await service.recallForInjection('共享决策', ['shared'])
    expect(sharedOnly.includedIds).not.toContain(secret.id)
    // The seed's own body is the user's text and may mention the title; what must
    // not happen is the private record being pulled in as a candidate.
    const [sharedTrace] = service.recentRecallTraces(1)
    expect(sharedTrace?.candidates.some((candidate) => candidate.memoryId === secret.id)).toBe(false)

    // The same query with the desktop scope may read it.
    const desktop = await service.recallForInjection('共享决策', ['shared', 'desktop-private'])
    expect(desktop.includedIds).toContain(secret.id)
  })
})

describe('trace agrees with what was injected', () => {
  it('includedIds and usedTokens match the rendered block', async () => {
    await seedLinkedPair()
    const injected = await service.recallForInjection('Markdown 唯一事实来源')
    const [trace] = service.recentRecallTraces(1)
    expect(trace).toBeDefined()
    expect(trace?.mode).toBe('injection')
    expect(trace?.includedIds).toEqual(injected.includedIds)
    expect(trace?.usedTokens).toBe(injected.usedTokens)
    // Candidates that ran out of budget are still listed, marked included:false.
    for (const candidate of trace?.candidates ?? []) {
      expect(candidate.included).toBe(injected.includedIds.includes(candidate.memoryId))
    }
  })

  it('never stores the question, a session id or the vault path', async () => {
    await seedLinkedPair()
    await service.recallForInjection('为什么只留 Markdown 当事实来源')
    const [trace] = service.recentRecallTraces(1)
    const serialised = JSON.stringify(trace)
    expect(serialised).not.toContain('为什么只留 Markdown 当事实来源')
    expect(serialised).not.toContain(vault)
    expect(serialised).not.toContain(root)
  })

  it('reports a readable title for every candidate', async () => {
    await seedLinkedPair()
    await service.recallForInjection('Markdown 唯一事实来源')
    const [trace] = service.recentRecallTraces(1)
    expect(trace?.candidates.length).toBeGreaterThan(0)
    for (const candidate of trace?.candidates ?? []) {
      expect(typeof candidate.title).toBe('string')
      expect(candidate.title?.length).toBeGreaterThan(0)
    }
  })

  it('keeps only the most recent traces, newest first', async () => {
    await seedLinkedPair()
    for (let i = 0; i < 25; i += 1) {
      await service.recallForInjection('Markdown 唯一事实来源')
    }
    const traces = service.recentRecallTraces(20)
    expect(traces).toHaveLength(20)
    const times = traces.map((entry) => Date.parse(entry.at))
    for (let i = 1; i < times.length; i += 1) {
      expect(times[i - 1]).toBeGreaterThanOrEqual(times[i] ?? 0)
    }
  })
})

describe('previewRecall explains the algorithm', () => {
  it('returns a preview trace with seeds and channel statistics', async () => {
    await seedLinkedPair()
    const preview = service.previewRecall('Markdown 唯一事实来源')
    expect(preview.trace.mode).toBe('preview')
    expect(preview.trace.strategy).toBe('hybrid')
    expect(preview.trace.seeds.length).toBeGreaterThan(0)
    const graph = preview.trace.sources.find((source) => source.name === 'graph')
    expect(graph?.status).toBe('used')
    expect(graph?.candidateCount).toBeGreaterThan(0)
  })

  it('legacy preview reports the graph channel as disabled', async () => {
    await seedLinkedPair()
    const preview = service.previewRecall('Markdown 唯一事实来源', undefined, { strategy: 'legacy' })
    expect(preview.trace.strategy).toBe('legacy')
    const graph = preview.trace.sources.find((source) => source.name === 'graph')
    expect(graph?.status).toBe('disabled')
    expect(preview.trace.seeds).toEqual([])
  })

  it('a question with no strong seed explains itself instead of guessing', async () => {
    await seedLinkedPair()
    const preview = service.previewRecall('量子纠缠实验')
    expect(preview.includedIds).toEqual([])
    expect(preview.trace.fallback).toBe('no-strong-seed')
  })
})

describe('memory_search uses the same engine', () => {
  async function search(args: Record<string, unknown>): Promise<{ results: { id: string; channels?: string[]; relation?: { kind: string } }[] }> {
    const tools = buildToolDefinitions(service, undefined, undefined)
    const tool = tools.find((entry) => entry.name === 'memory_search')
    if (tool === undefined) throw new Error('memory_search missing')
    return (await tool.execute(args, { agent: { session: { id: 's', header: {} } } })) as {
      results: { id: string; channels?: string[]; relation?: { kind: string } }[]
    }
  }

  it('returns the linked memory and says which relation brought it in', async () => {
    const pair = await seedLinkedPair()
    const answer = await search({ query: 'Markdown 唯一事实来源', limit: 10 })
    const ids = answer.results.map((entry) => entry.id)
    expect(ids).toContain(pair.decision)
    expect(ids).toContain(pair.experience)
    const linked = answer.results.find((entry) => entry.id === pair.experience)
    expect(linked?.channels).toContain('graph')
    expect(linked?.relation?.kind).toBe('manual')
  })

  it('still honours the model-supplied limit', async () => {
    await seedLinkedPair()
    const answer = await search({ query: 'Markdown 唯一事实来源', limit: 1 })
    expect(answer.results).toHaveLength(1)
  })

  it('records a tool trace', async () => {
    await seedLinkedPair()
    await search({ query: 'Markdown 唯一事实来源', limit: 5 })
    const traces = service.recentRecallTraces(5)
    expect(traces.some((entry) => entry.mode === 'tool')).toBe(true)
  })
})

describe('recallStrategy setting', () => {
  it('can be switched back to legacy without changing anything else', async () => {
    const pair = await seedLinkedPair()
    await service.setSettings({ recallStrategy: 'legacy' })
    const injected = await service.recallForInjection('Markdown 唯一事实来源')
    expect(injected.includedIds).toEqual([pair.decision])

    await service.setSettings({ recallStrategy: 'hybrid' })
    const hybrid = await service.recallForInjection('Markdown 唯一事实来源')
    expect(hybrid.includedIds).toContain(pair.experience)
  })
})
