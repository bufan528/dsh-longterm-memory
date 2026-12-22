/**
 * Index building, incremental synchronisation, and persistence.
 *
 * The index is a *derived* artefact: it can always be rebuilt from the Markdown
 * notes and deleting it loses nothing. It is persisted as JSON rather than
 * SQLite so that the plugin needs no native module, the file stays inspectable
 * by a human, and a partially written file can never be mistaken for valid data
 * (the read validates the shape and falls back to a rebuild).
 *
 * @module dsh-longterm-memory/host/core/indexing
 */

import { join } from 'node:path'
import { appendFile } from 'node:fs/promises'
import {
  DEFAULT_VISIBILITY,
  TYPE_DESCRIPTORS,
  VAULT_DIRS,
  deriveSourceTrust,
  isMemoryChannel,
  isMemoryVisibility,
  type JournalEntry,
} from '../../shared/types.js'
import { extractWikilinkRefs } from '../../shared/markdown.js'
import {
  INDEX_FORMAT_VERSION,
  type IndexRecord,
  type MemoryIndex,
  checksum,
  deriveIndex,
  emptyIndex,
  fieldTokens,
  normalizeLinkTarget,
  termWeights,
} from '../../shared/search.js'
import {
  AUTO_LINK_END,
  AUTO_LINK_START,
  EMPTY_EVIDENCE,
  SECTION_EVIDENCE,
  SECTION_RELATED,
  SECTION_SUMMARY,
} from '../../shared/markdown.js'
import { FsError, directorySignature, ensureDir, readTextIfExists, statOrNull, vaultAbsolutePath, writeFileAtomic } from './fsx.js'

/** Headings the renderer always writes; their text carries no memory-specific meaning. */
const CANONICAL_SECTIONS = new Set([SECTION_SUMMARY, SECTION_EVIDENCE, SECTION_RELATED])

/**
 * Drop the generated auto-link block from a body before tokenising it.
 *
 * The block is derived data — it is rebuilt from the relation graph on every
 * rebuild — and it always reads 「正文提及「…」 · 共享标签：… · 内容相近」. Indexing
 * it made 共享标签 and 内容相近 match every auto-linked note, and the link targets
 * are already indexed as relation metadata.
 */
function withoutAutoLinks(body: string): string {
  const start = body.indexOf(AUTO_LINK_START)
  if (start < 0) return body
  const end = body.indexOf(AUTO_LINK_END, start)
  if (end < 0) return body.slice(0, start)
  return `${body.slice(0, start)}${body.slice(end + AUTO_LINK_END.length)}`
}
import { layoutFor, type VaultLayout } from './layout.js'
import { SCAN_SKIP_DIRS, memoryMarkdownRoots, scanVault, scanVaultIncremental, type CachedFileEntry, type LoadedDocument, type RejectedDocument } from './repository.js'

interface PersistedIndex {
  version: number
  builtAt: string
  vaultPath: string
  records: IndexRecord[]
  /** Markdown-tree fingerprint captured before the scan that produced records. */
  directorySignature?: string
  discoveredFileCount?: number
}

export interface BuildIndexResult {
  index: MemoryIndex
  rejected: RejectedDocument[]
  ignored: number
  /** Ids carried by more than one file; see ScanResult.duplicates. */
  duplicates: { id: string; paths: string[] }[]
  /** Notes that were repaired during the build, with the repairs applied. */
  repaired: { id: string; relativePath: string; repairs: string[] }[]
  tookMs: number
}

/** Turn one parsed note into an index record. */
export function recordFromDocument(document: LoadedDocument): IndexRecord {
  const memory = document.memory
  const refs = extractWikilinkRefs(document.raw)
  // A target the user also linked by hand is a manual edge; keeping it out of
  // `autoLinks` makes the provenance badge truthful.
  const manualTargets = new Set(memory.related.map(normalizeLinkTarget))
  const autoLinks = (memory.relatedAuto ?? [])
    .filter((link) => !manualTargets.has(normalizeLinkTarget(link.target)))
    .map((link) => link.target)
  const autoLinkReasons: Record<string, string> = {}
  for (const link of memory.relatedAuto ?? []) {
    if (manualTargets.has(normalizeLinkTarget(link.target))) continue
    const target = link.target.trim()
    const reason = link.reason.trim().slice(0, 300)
    if (target.length === 0 || reason.length === 0) continue
    autoLinkReasons[target] = reason
  }
  const linkContexts: Record<string, string[]> = {}
  for (const ref of refs) {
    const bucket = linkContexts[ref.target]
    if (bucket === undefined) linkContexts[ref.target] = [ref.context]
    else if (!bucket.includes(ref.context)) bucket.push(ref.context)
  }
  const tokens = fieldTokens({
    title: memory.title,
    aliases: memory.aliases,
    tags: memory.tags,
    summary: memory.summary,
    // Canonical headings are structure, not content. Every note carries 「核心内容」
    // / 「来源与依据」 / 「相关记忆」, so indexing them made 来源 and 核心 match the
    // entire vault — two-character terms that passed any relevance floor and
    // crowded real hits out of the top of the list. Custom headings still count.
    body: [
      memory.sections
        .map((section) => {
          const body = section.body.trim() === EMPTY_EVIDENCE ? '' : withoutAutoLinks(section.body)
          return CANONICAL_SECTIONS.has(section.heading) ? body : `${section.heading}\n${body}`
        })
        .join('\n'),
      // The empty-evidence placeholder is filler too: 「暂无可追溯来源」 otherwise
      // makes 来源 match every note that has no evidence recorded.
      memory.evidence.trim() === EMPTY_EVIDENCE ? '' : memory.evidence,
    ].join('\n'),
  })
  return {
    id: memory.id,
    path: document.relativePath,
    type: memory.type,
    status: memory.status,
    title: memory.title,
    tags: [...memory.tags],
    aliases: [...memory.aliases],
    confidence: memory.confidence,
    importance: memory.importance,
    pinned: memory.pinned,
    visibility: memory.visibility,
    sourceChannels: [...memory.sourceChannels],
    sourceTrust: memory.sourceTrust ?? deriveSourceTrust(memory.sourceChannels),
    ...(memory.validFrom === undefined ? {} : { validFrom: memory.validFrom }),
    ...(memory.validUntil === undefined ? {} : { validUntil: memory.validUntil }),
    ...(memory.project === undefined ? {} : { project: memory.project }),
    createdAt: memory.createdAt,
    updatedAt: memory.updatedAt,
    preview: memory.summary.replace(/\s+/g, ' ').trim().slice(0, 320),
    terms: termWeights(tokens),
    links: [...new Set([...memory.related, ...autoLinks, ...refs.map((ref) => ref.target)])],
    ...(autoLinks.length === 0 ? {} : { autoLinks: [...new Set(autoLinks)] }),
    ...(Object.keys(autoLinkReasons).length === 0 ? {} : { autoLinkReasons }),
    ...(Object.keys(linkContexts).length === 0 ? {} : { linkContexts }),
    size: document.size,
    mtimeMs: document.mtimeMs,
    checksum: document.checksum,
  }
}

/** Build a complete index from the vault's Markdown. */
export async function buildIndex(root: string): Promise<BuildIndexResult> {
  const started = Date.now()
  const index = emptyIndex(root)
  const scan = await scanVault(root)
  index.directorySignature = scan.directorySignature
  index.discoveredFileCount = scan.markdownFileCount
  const repaired: BuildIndexResult['repaired'] = []

  for (const document of scan.documents) {
    index.records.set(document.id, recordFromDocument(document))
    if (document.repairs.length > 0) {
      repaired.push({ id: document.id, relativePath: document.relativePath, repairs: document.repairs })
    }
  }
  index.builtAt = new Date().toISOString()
  deriveIndex(index)

  return { index, rejected: scan.rejected, ignored: scan.ignored, duplicates: scan.duplicates, repaired, tookMs: Date.now() - started }
}

export interface SyncResult {
  index: MemoryIndex
  added: string[]
  updated: string[]
  removed: string[]
  unchanged: number
  rejected: RejectedDocument[]
  duplicates: { id: string; paths: string[] }[]
  repaired: BuildIndexResult['repaired']
}

export interface SyncOptions {
  /** Bypass the stat-based skip cache and re-read every Markdown note. */
  forceFull?: boolean
}

/**
 * Bring an existing index up to date without re-tokenising unchanged notes.
 *
 * When `forceFull` is not set, notes whose `path`, `size`, and `mtimeMs` match
 * the current index are reused without reading or parsing Markdown. Pass
 * `{ forceFull: true }` to re-read every file regardless of stat metadata.
 */
export async function syncIndex(root: string, index: MemoryIndex, options?: SyncOptions): Promise<SyncResult> {
  const cachedByPath = new Map<string, CachedFileEntry>()
  if (options?.forceFull !== true) {
    for (const record of index.records.values()) {
      cachedByPath.set(record.path, {
        id: record.id,
        path: record.path,
        size: record.size,
        mtimeMs: record.mtimeMs,
      })
    }
  }
  const scan = options?.forceFull === true
    ? { ...(await scanVault(root)), reused: [] as { id: string; relativePath: string }[] }
    : await scanVaultIncremental(root, cachedByPath)

  index.directorySignature = scan.directorySignature
  index.discoveredFileCount = scan.markdownFileCount
  const seen = new Set<string>()
  const added: string[] = []
  const updated: string[] = []
  let unchanged = 0
  const repaired: BuildIndexResult['repaired'] = []
  let mutated = false

  for (const entry of scan.reused) {
    seen.add(entry.id)
    unchanged += 1
  }

  for (const document of scan.documents) {
    seen.add(document.id)
    const existing = index.records.get(document.id)
    if (existing === undefined) {
      index.records.set(document.id, recordFromDocument(document))
      added.push(document.id)
      mutated = true
    } else if (existing.checksum !== document.checksum) {
      index.records.set(document.id, recordFromDocument(document))
      updated.push(document.id)
      mutated = true
    } else {
      // Content identical, but a human may have moved the file between folders.
      if (existing.path !== document.relativePath || existing.mtimeMs !== document.mtimeMs) {
        existing.path = document.relativePath
        existing.mtimeMs = document.mtimeMs
        existing.size = document.size
        mutated = true
      }
      unchanged += 1
    }
    if (document.repairs.length > 0) {
      repaired.push({ id: document.id, relativePath: document.relativePath, repairs: document.repairs })
    }
  }

  const removed: string[] = []
  for (const id of [...index.records.keys()]) {
    if (seen.has(id)) continue
    index.records.delete(id)
    removed.push(id)
    mutated = true
  }

  if (mutated || added.length > 0 || removed.length > 0 || updated.length > 0) {
    index.builtAt = new Date().toISOString()
    deriveIndex(index)
  }
  return { index, added, updated, removed, unchanged, rejected: scan.rejected, duplicates: scan.duplicates, repaired }
}

/** Ids whose file on disk no longer matches the indexed fingerprint. */
export async function detectOutOfSync(root: string, index: MemoryIndex): Promise<string[]> {
  const out: string[] = []
  for (const record of index.records.values()) {
    const absolute = vaultAbsolutePath(root, record.path)
    const stat = await statOrNull(absolute)
    if (stat === null) {
      out.push(record.id)
      continue
    }
    if (stat.size !== record.size || stat.mtimeMs !== record.mtimeMs) out.push(record.id)
  }
  return out
}

/**
 * Fast startup freshness check against the persisted index.
 *
 * This is deliberately a *skip* predicate, never a replacement for Markdown:
 * a false negative only delays a sync until the next explicit action, while a
 * false positive falls back to the existing full sync. It never mutates data.
 */
export async function indexLooksFresh(root: string, index: MemoryIndex): Promise<boolean> {
  if (index.records.size === 0 || index.directorySignature === undefined || index.discoveredFileCount === undefined) return false
  const snapshot = await memoryTreeSignature(root)
  // Equality is required: a newer file can only be learned about by scanning.
  // Letting a larger count pass would silently hide staff-authored Markdown.
  if (snapshot.fileCount !== index.discoveredFileCount || snapshot.signature !== index.directorySignature) return false
  for (const record of index.records.values()) {
    const stat = await statOrNull(vaultAbsolutePath(root, record.path))
    if (stat === null || stat.size !== record.size || stat.mtimeMs !== record.mtimeMs) return false
  }
  return true
}

/** One shared snapshot implementation for build, sync and startup freshness. */
async function memoryTreeSignature(root: string): Promise<{ signature: string; fileCount: number }> {
  // Keep the exact same memory-only roots and skip rules as scanVault. Sharing
  // this definition prevents generated Index/ notes from invalidating the index.
  return directorySignature(memoryMarkdownRoots(root), ['.md'], { skipDirs: SCAN_SKIP_DIRS })
}

/** Persist the index. Failure is reported but never blocks a write. */
export async function persistIndex(layout: VaultLayout, index: MemoryIndex): Promise<void> {
  const payload: PersistedIndex = {
    version: INDEX_FORMAT_VERSION,
    builtAt: index.builtAt,
    vaultPath: index.vaultPath,
    records: [...index.records.values()],
    ...(index.directorySignature === undefined ? {} : { directorySignature: index.directorySignature }),
    ...(index.discoveredFileCount === undefined ? {} : { discoveredFileCount: index.discoveredFileCount }),
  }
  await ensureDir(layout.root)
  await writeFileAtomic(layout.index, `${JSON.stringify(payload)}\n`)
}

export type LoadIndexResult =
  | { ok: true; index: MemoryIndex; reason?: undefined }
  | { ok: false; index: null; reason: string }

/**
 * Load a persisted index.
 *
 * Every field that matters is checked before the file is trusted. A partial
 * write, a hand-edited file, a future format version, or an index built for a
 * different vault all resolve to `ok: false`, which the caller answers by
 * rebuilding from Markdown. This is why a corrupt index is never data loss.
 */
export async function loadIndex(layout: VaultLayout): Promise<LoadIndexResult> {
  const raw = await readTextIfExists(layout.index)
  if (raw === null) return { ok: false, index: null, reason: '索引文件不存在' }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    return { ok: false, index: null, reason: `索引文件不是合法 JSON：${describeError(error)}` }
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, index: null, reason: '索引文件结构不是对象' }
  }
  const candidate = parsed as Partial<PersistedIndex>
  if (candidate.version !== INDEX_FORMAT_VERSION) {
    return { ok: false, index: null, reason: `索引格式版本不匹配（文件 ${String(candidate.version)}，期望 ${String(INDEX_FORMAT_VERSION)}）` }
  }
  if (!Array.isArray(candidate.records)) return { ok: false, index: null, reason: '索引缺少 records 数组' }
  if (typeof candidate.vaultPath !== 'string') return { ok: false, index: null, reason: '索引缺少 vaultPath' }
  if (typeof candidate.directorySignature !== 'string' || candidate.directorySignature.length === 0) {
    return { ok: false, index: null, reason: '索引缺少 Markdown 目录指纹' }
  }
  if (typeof candidate.discoveredFileCount !== 'number' || !Number.isInteger(candidate.discoveredFileCount) || candidate.discoveredFileCount < 0) {
    return { ok: false, index: null, reason: '索引缺少有效的 Markdown 文件数' }
  }

  const index = emptyIndex(candidate.vaultPath)
  index.builtAt = typeof candidate.builtAt === 'string' ? candidate.builtAt : new Date().toISOString()
  index.directorySignature = candidate.directorySignature
  index.discoveredFileCount = candidate.discoveredFileCount
  for (const entry of candidate.records) {
    const record = validateRecord(entry)
    if (record === null) return { ok: false, index: null, reason: '索引中存在损坏的记录，已放弃该索引' }
    index.records.set(record.id, record)
  }
  deriveIndex(index)
  return { ok: true, index }
}

function validateRecord(value: unknown): IndexRecord | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null
  const record = value as Partial<IndexRecord>
  if (typeof record.id !== 'string' || record.id.length === 0) return null
  if (typeof record.path !== 'string' || typeof record.title !== 'string') return null
  if (typeof record.type !== 'string' || typeof record.status !== 'string') return null
  if (typeof record.updatedAt !== 'string' || typeof record.createdAt !== 'string') return null
  if (typeof record.checksum !== 'string') return null
  if (!Array.isArray(record.tags) || !Array.isArray(record.aliases) || !Array.isArray(record.links)) return null
  if (record.terms === null || typeof record.terms !== 'object' || Array.isArray(record.terms)) return null
  const terms: Record<string, number> = {}
  for (const [term, weight] of Object.entries(record.terms as Record<string, unknown>)) {
    if (typeof weight !== 'number' || !Number.isFinite(weight)) return null
    terms[term] = weight
  }
  const linkContexts = parseLinkContexts(record.linkContexts)
  const autoLinkReasons = parseAutoLinkReasons(record.autoLinkReasons)
  return {
    id: record.id,
    path: record.path,
    type: record.type,
    status: record.status,
    title: record.title,
    tags: record.tags.filter((tag): tag is string => typeof tag === 'string'),
    aliases: record.aliases.filter((alias): alias is string => typeof alias === 'string'),
    confidence: typeof record.confidence === 'string' ? record.confidence : 'medium',
    importance: typeof record.importance === 'number' ? record.importance : 50,
    pinned: record.pinned === true,
    // A persisted index that predates the field must not be read as `shared`;
    // the restrictive default keeps it out of the other interface until rebuilt.
    visibility: isMemoryVisibility(record.visibility) ? record.visibility : DEFAULT_VISIBILITY,
    sourceChannels: Array.isArray(record.sourceChannels)
      ? record.sourceChannels.filter(isMemoryChannel)
      : [],
    ...(typeof record.project === 'string' && record.project.trim().length > 0
      ? { project: record.project.trim().slice(0, 200) }
      : {}),
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    preview: typeof record.preview === 'string' ? record.preview : '',
    terms,
    links: record.links.filter((link): link is string => typeof link === 'string'),
    ...(Array.isArray(record.autoLinks)
      ? { autoLinks: record.autoLinks.filter((link): link is string => typeof link === 'string') }
      : {}),
    ...(autoLinkReasons === undefined ? {} : { autoLinkReasons }),
    ...(linkContexts === undefined ? {} : { linkContexts }),
    size: typeof record.size === 'number' ? record.size : 0,
    mtimeMs: typeof record.mtimeMs === 'number' ? record.mtimeMs : 0,
    checksum: record.checksum,
  }
}

/**
 * Read `linkContexts` leniently.
 *
 * It is presentation data: a malformed entry is dropped rather than rejecting
 * the whole record (and forcing a rebuild of a perfectly good index).
 */
function parseLinkContexts(value: unknown): Record<string, string[]> | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined
  const out: Record<string, string[]> = {}
  for (const [target, contexts] of Object.entries(value as Record<string, unknown>)) {
    if (target.length === 0 || !Array.isArray(contexts)) continue
    const lines = contexts.filter((line): line is string => typeof line === 'string' && line.length > 0)
    if (lines.length > 0) out[target] = lines.slice(0, 4)
  }
  return Object.keys(out).length === 0 ? undefined : out
}

/**
 * Read `autoLinkReasons` leniently.
 *
 * Like `linkContexts` this is presentation data: a malformed entry is dropped
 * rather than rejecting a record and forcing a full rebuild.
 */
function parseAutoLinkReasons(value: unknown): Record<string, string> | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined
  const out: Record<string, string> = {}
  for (const [target, reason] of Object.entries(value as Record<string, unknown>).slice(0, 32)) {
    if (target.length === 0 || typeof reason !== 'string') continue
    const trimmed = reason.trim().slice(0, 300)
    if (trimmed.length > 0) out[target] = trimmed
  }
  return Object.keys(out).length === 0 ? undefined : out
}

/** Record a rebuild in the journal so the human can see when it happened and why. */
export async function journalIndexEvent(layout: VaultLayout, entry: JournalEntry): Promise<void> {
  await ensureDir(layout.journalDir)
  const month = entry.at.slice(0, 7)
  await appendFile(join(layout.journalDir, `${month}.jsonl`), `${JSON.stringify(entry)}\n`, 'utf8')
}

/**
 * Rewrite the human-readable index notes.
 *
 * These are the files a user browses in Obsidian, so they are regenerated
 * wholesale on every rebuild and clearly marked as generated.
 */
export async function writeIndexNotes(root: string, index: MemoryIndex): Promise<string[]> {
  const written: string[] = []
  const byType = new Map<string, IndexRecord[]>()
  for (const record of index.records.values()) {
    const bucket = byType.get(record.type)
    if (bucket === undefined) byType.set(record.type, [record])
    else bucket.push(record)
  }

  const sections: string[] = []
  for (const descriptor of Object.values(TYPE_DESCRIPTORS)) {
    const records = (byType.get(descriptor.type) ?? []).sort(byImportanceThenRecency)
    sections.push(`## ${descriptor.labelZh}（${String(records.length)}）`, '')
    if (records.length === 0) {
      sections.push('_（暂无）_', '')
      continue
    }
    for (const record of records) {
      sections.push(`- [[${record.title}]] — \`${record.id}\` · ${record.status} · ${record.updatedAt.slice(0, 10)}`)
    }
    sections.push('')
  }

  const allContent = renderGeneratedNote(
    '全部记忆',
    `共 ${String(index.records.size)} 条记忆，索引构建于 ${index.builtAt}。`,
    sections,
  )
  const allPath = join(root, VAULT_DIRS.index, 'all-memories.md')
  await writeFileAtomic(allPath, allContent)
  written.push('Index/all-memories.md')

  for (const descriptor of Object.values(TYPE_DESCRIPTORS)) {
    const records = (byType.get(descriptor.type) ?? []).sort(byImportanceThenRecency)
    const body: string[] = []
    if (records.length === 0) body.push('_（暂无）_', '')
    else {
      for (const record of records) {
        body.push(`- [[${record.title}]] — \`${record.id}\` · ${record.status} · ${record.updatedAt.slice(0, 10)}`)
        if (record.preview.length > 0) body.push(`  ${record.preview}`)
      }
      body.push('')
    }
    const path = join(root, VAULT_DIRS.index, `${descriptor.type}.md`)
    await writeFileAtomic(
      path,
      renderGeneratedNote(descriptor.labelZh, `共 ${String(records.length)} 条。`, body),
    )
    written.push(`Index/${descriptor.type}.md`)
  }

  return written
}

function renderGeneratedNote(title: string, subtitle: string, body: readonly string[]): string {
  return `---
generated_by: dsh-longterm-memory
generated_at: ${new Date().toISOString()}
---

# ${title}

> 本页由插件在重建索引时自动生成，手动修改会在下次重建时被覆盖。
> 记忆本身是独立的 Markdown 文件；本页只是便于浏览的索引。

${subtitle}

${body.join('\n')}
`
}

function byImportanceThenRecency(a: IndexRecord, b: IndexRecord): number {
  if (b.importance !== a.importance) return b.importance - a.importance
  const aTime = Date.parse(a.updatedAt)
  const bTime = Date.parse(b.updatedAt)
  if (bTime !== aTime) return bTime - aTime
  return a.title.localeCompare(b.title, 'zh-Hans-CN')
}

/** Export for callers that persist an index they built elsewhere. */
export { checksum }

/** Guard used by the service to ensure the vault has an index before a query. */
export async function assertIndexFile(layout: VaultLayout): Promise<void> {
  const stat = await statOrNull(layout.index)
  if (stat !== null && stat.isDirectory) {
    throw new FsError('FS_INVALID_PATH', `索引路径是一个目录而不是文件：${layout.index}`, layout.index)
  }
}

export { layoutFor }

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
