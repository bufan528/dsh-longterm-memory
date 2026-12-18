/**
 * POSIX path separator regression (issues #2 / #3).
 *
 * Vault-relative paths are `/`-separated in the index, journal and Markdown
 * filenames on every platform. The old code turned `/` into a literal `\` before
 * `path.join`, which on Linux/macOS created one file whose name contained
 * backslashes; `findPreviousPath()` then treated it as a stale copy of the
 * expected `/`-separated note and removed it, so `memory_save` reported success
 * while no note existed on disk.
 *
 * The static guard lives in `scripts/lint.mjs` (no `.join('\\')` in source); this
 * suite pins the runtime behaviour on real files so a POSIX runner in CI fails if
 * the bug returns.
 *
 * @module tests/integration/vault-path-portability.test
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { readFile, readdir } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { cleanup, makeTempRoot } from '../helpers.js'
import { MemoryService } from '../../src/host/core/service.js'
import { noteAbsolutePath, scanVault } from '../../src/host/core/repository.js'
import { vaultAbsolutePath } from '../../src/host/core/fsx.js'
import type { SaveRequest } from '../../src/shared/protocol.js'

let root: string
let vault: string
let service: MemoryService

beforeEach(async () => {
  root = await makeTempRoot('path-portability')
  vault = join(root, 'DSH Memory')
  service = new MemoryService({ configuredVaultPath: vault, configSettings: { language: 'zh' } })
  await service.initialize(vault)
})

afterEach(async () => {
  await cleanup(root)
})

function preference(overrides: Partial<SaveRequest> = {}): SaveRequest {
  return {
    type: 'preference',
    title: '称呼：小鹿',
    summary: '用户希望被称呼为小鹿。',
    tags: ['preference'],
    confidence: 'high',
    importance: 70,
    evidence: '用户原话。',
    ...overrides,
  }
}

describe('vault-relative paths use the host separator, never a literal backslash', () => {
  it('joins `/`-separated relative paths with platform rules', () => {
    const absolute = vaultAbsolutePath(vault, 'Preferences/称呼-mem_abc.md')
    expect(absolute).toBe(join(vault, 'Preferences', '称呼-mem_abc.md'))
    expect(basename(absolute)).toBe('称呼-mem_abc.md')
    expect(dirname(absolute)).toBe(join(vault, 'Preferences'))
    expect(noteAbsolutePath(vault, 'Knowledge/x.md')).toBe(join(vault, 'Knowledge', 'x.md'))
  })

  it('memory_save leaves a real note under the type directory and no backslash filename', async () => {
    const saved = await service.save(preference())
    const detail = await service.get(saved.id)

    expect(detail.relativePath.startsWith('Preferences/')).toBe(true)
    expect(detail.relativePath.includes('\\')).toBe(false)
    expect(detail.absolutePath).toBe(vaultAbsolutePath(vault, detail.relativePath))

    // The exact regression: a root entry whose name contains literal backslashes.
    const topLevel = await readdir(vault)
    expect(topLevel.filter((name) => name.includes('\\'))).toEqual([])
    const preferencesDir = await readdir(join(vault, 'Preferences'))
    expect(preferencesDir).toContain(basename(detail.relativePath))

    const scanned = await scanVault(vault)
    const matches = scanned.documents.filter((document) => document.id === saved.id)
    expect(matches).toHaveLength(1)
    expect(matches[0]?.relativePath).toBe(detail.relativePath)

    const hits = service.search({ text: '小鹿' }).hits
    expect(hits.some((hit) => hit.record.id === saved.id)).toBe(true)
  })

  it('a status move removes only the old copy and keeps the new note readable', async () => {
    const saved = await service.save(preference({ title: '称呼：另一条', summary: '用于验证状态迁移时旧副本清理不会误删新文件。' }))
    const before = await service.get(saved.id)

    await service.setStatus(saved.id, 'archived', '测试状态迁移')
    const after = await service.get(saved.id)

    expect(after.relativePath.startsWith('Archive/')).toBe(true)
    expect(after.relativePath).not.toBe(before.relativePath)
    await expect(readFile(vaultAbsolutePath(vault, before.relativePath), 'utf8')).rejects.toThrow()
    const content = await readFile(vaultAbsolutePath(vault, after.relativePath), 'utf8')
    expect(content.length).toBeGreaterThan(0)

    const scanned = await scanVault(vault)
    expect(scanned.documents.filter((document) => document.id === saved.id)).toHaveLength(1)
    expect(service.search({ text: '状态迁移' }).hits.some((hit) => hit.record.id === saved.id)).toBe(true)
  })
})
