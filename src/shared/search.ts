/**
 * Pure tokenizer and ranking for the local memory index.
 *
 * The index is a keyword index, not a semantic one: it must work with zero
 * external services. CJK text is tokenised into unigrams and bigrams because
 * those scripts do not separate words with spaces; Latin text is tokenised into
 * lower-cased word runs.
 *
 * @module dsh-longterm-memory/shared/search
 */

import { DEFAULT_VISIBILITY, deriveSourceTrust, isSourceTrust } from './types.js'

/**
 * Bumped when tokenisation or scoring changes so a stale index is rebuilt.
 *
 * v4 adds `visibility` / `sourceChannels` to each record. An index built by v3
 * has no visibility, so every record would be treated as the restrictive
 * default — including memories the user had marked `shared`. Rebuilding once is
 * cheaper than explaining that mismatch, so the version bump forces it.
 *
 * v5 adds `linkContexts`, the line each `[[wikilink]]` came from. An older index
 * would otherwise keep rendering backlinks without their surrounding sentence
 * until every linked note was edited, so it is rebuilt once.
 *
 * v6 adds `autoLinks`, the targets the plugin inferred. Without it the page
 * cannot tell an inferred relation from a user-authored one.
 *
 * v7 adds `autoLinkReasons`, the human sentence the extractor wrote next to each
 * inferred link. The graph page shows it in the relation list, and an index
 * without it would keep explaining automatic edges as "no reason recorded".
 *
 * v8 adds `project`, the optional project scope used to keep one repository's
 * state out of another. Absence remains global, so old notes need no migration.
 *
 * v10 stops indexing the generated section headings (they made 「来源」 match every
 * memory). The stored shape is unchanged, but the terms are, so v9 indexes are
 * rebuilt once rather than served with stale tokens.
 *
 * v9 persists the Markdown-tree fingerprint used by the fast startup path.
 * Without it a same-count delete/add could look unchanged and hide a new note;
 * older indexes are rebuilt once so every v9 index carries a comparable snapshot.
 *
 * v11 adds `sourceTrust`, `validFrom` and `validUntil` to each record so recall can
 * downweight low-trust sources and honour validity windows without re-parsing notes.
 */
export const INDEX_FORMAT_VERSION = 11

const CJK = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uac00-\ud7af]/
const WORD = /[a-z0-9][a-z0-9_]*/g
const MAX_TOKENS_PER_FIELD = 4000

/** Tokenise one string into index terms. */
export function tokenize(text: string): string[] {
  if (text.length === 0) return []
  const lowered = text.toLowerCase().normalize('NFKC')
  const out: string[] = []

  // Latin/numeric runs.
  for (const match of lowered.matchAll(WORD)) {
    const token = match[0]
    if (token.length === 1 && !/[0-9]/.test(token)) continue // single letters carry no signal
    out.push(token)
    if (out.length >= MAX_TOKENS_PER_FIELD) return dedupe(out)
  }

  // CJK runs → unigrams + bigrams.
  let run: string[] = []
  const flush = (): void => {
    if (run.length === 0) return
    for (const char of run) out.push(char)
    for (let index = 0; index + 1 < run.length; index += 1) out.push(`${run[index]}${run[index + 1]}`)
    run = []
  }
  for (const char of lowered) {
    if (CJK.test(char)) run.push(char)
    else flush()
  }
  flush()

  return dedupe(out).slice(0, MAX_TOKENS_PER_FIELD)
}

function dedupe(values: string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const value of values) {
    if (seen.has(value)) continue
    seen.add(value)
    out.push(value)
  }
  return out
}

/** Weighted field tokens for one document. */
export interface FieldTokens {
  title: string[]
  aliases: string[]
  tags: string[]
  summary: string[]
  body: string[]
}

/** Token counts with the per-field boosts already folded in. */
export function fieldTokens(input: {
  title: string
  aliases: readonly string[]
  tags: readonly string[]
  summary: string
  body: string
}): FieldTokens {
  return {
    title: tokenize(input.title),
    aliases: input.aliases.flatMap((alias) => tokenize(alias)),
    tags: input.tags.flatMap((tag) => tokenize(tag)),
    summary: tokenize(input.summary),
    body: tokenize(input.body),
  }
}

/** Per-field multipliers chosen so a title hit outranks a body hit by ~8x. */
const FIELD_WEIGHT = {
  title: 8,
  aliases: 6,
  tags: 6,
  summary: 3,
  body: 1,
} as const

/**
 * Fold field tokens into one term→weight map.
 *
 * Repetition inside a field is damped by `1 + log(count)` so a note that repeats
 * a word cannot dominate a note that uses it once.
 */
export function termWeights(tokens: FieldTokens): Record<string, number> {
  const counts = new Map<string, Record<keyof FieldTokens, number>>()
  const bump = (field: keyof FieldTokens, term: string): void => {
    let entry = counts.get(term)
    if (entry === undefined) {
      entry = { title: 0, aliases: 0, tags: 0, summary: 0, body: 0 }
      counts.set(term, entry)
    }
    entry[field] += 1
  }
  for (const field of ['title', 'aliases', 'tags', 'summary', 'body'] as const) {
    for (const term of tokens[field]) bump(field, term)
  }

  const weights: Record<string, number> = {}
  for (const [term, perField] of counts) {
    let weight = 0
    for (const field of ['title', 'aliases', 'tags', 'summary', 'body'] as const) {
      const count = perField[field]
      if (count === 0) continue
      weight += FIELD_WEIGHT[field] * (1 + Math.log(count))
    }
    weights[term] = round(weight)
  }
  return weights
}

/** One indexed document. Persistent: keep it small and plain-JSON. */
export interface IndexRecord {
  id: string
  /** Path relative to the vault root, using `/` separators. */
  path: string
  type: string
  status: string
  title: string
  tags: string[]
  aliases: string[]
  confidence: string
  importance: number
  pinned: boolean
  /**
   * Read scope. Absent in indexes written before the field existed; treat an
   * absent value as the restrictive default, never as `shared`.
   */
  visibility?: string
  /** Interfaces that contributed to this memory. Provenance only, never access. */
  sourceChannels?: string[]
  /** Provenance trust derived from sourceChannels when the note has no explicit field. */
  sourceTrust?: string
  /** Optional validity window; expired records are excluded from automatic injection. */
  validFrom?: string
  validUntil?: string
  /** Optional project scope; an absent value is a global memory. */
  project?: string
  createdAt: string
  updatedAt: string
  /** First ~320 characters of the summary, for result snippets. */
  preview: string
  /** Term → weight. */
  terms: Record<string, number>
  /** `[[wikilink]]` targets as written (may be titles or ids). */
  links: string[]
  /**
   * Link target → the line(s) it appeared on. Optional so an index built before
   * v5 still loads; the v5 rebuild fills it in.
   */
  linkContexts?: Record<string, string[]>
  /** Targets that came from the plugin's generated block, never from the user. */
  autoLinks?: string[]
  /**
   * Inferred target → the sentence explaining why the plugin linked it. Keyed by
   * the target as written in the note, matching `links` entries.
   */
  autoLinkReasons?: Record<string, string>
  /** Byte length and mtime of the source file, for external-change detection. */
  size: number
  mtimeMs: number
  /** Content fingerprint, used to skip re-tokenising an unchanged file. */
  checksum: string
}

/** A rebuilt, in-memory index. `postings` is derived, never persisted. */
export interface MemoryIndex {
  version: number
  builtAt: string
  vaultPath: string
  records: Map<string, IndexRecord>
  /** term → record ids */
  postings: Map<string, string[]>
  /** record id → outgoing links resolved to record ids */
  resolvedLinks: Map<string, string[]>
  /** Stat-only Markdown-tree snapshot captured immediately before the scan. */
  directorySignature?: string
  /** Number of Markdown files seen in that same snapshot. */
  discoveredFileCount?: number
}

export function emptyIndex(vaultPath: string): MemoryIndex {
  return {
    version: INDEX_FORMAT_VERSION,
    builtAt: new Date().toISOString(),
    vaultPath,
    records: new Map(),
    postings: new Map(),
    resolvedLinks: new Map(),
  }
}

/** Recompute postings and resolved links from records. */
export function deriveIndex(index: MemoryIndex): void {
  const postings = new Map<string, string[]>()
  for (const record of index.records.values()) {
    for (const term of Object.keys(record.terms)) {
      const bucket = postings.get(term)
      if (bucket === undefined) postings.set(term, [record.id])
      else bucket.push(record.id)
    }
  }
  index.postings = postings
  index.resolvedLinks = resolveLinks(index)
}

/** Case/width-folded link key; `.md` is dropped so both spellings resolve. */
export function normalizeLinkTarget(target: string): string {
  return target.trim().replace(/\.md$/i, '').normalize('NFKC').toLowerCase()
}

/**
 * Build the link resolver for one index.
 *
 * A target may be a memory id, a title, an alias, a vault-relative path, or a
 * file stem, tried in that order. Titles and aliases are first-wins so a
 * duplicated name cannot make resolution depend on Map iteration order.
 */
export function createLinkResolver(index: MemoryIndex): (target: string) => string | undefined {
  const byId = new Map<string, string>()
  const byTitle = new Map<string, string>()
  const byAlias = new Map<string, string>()
  const byPath = new Map<string, string>()
  const byStem = new Map<string, string>()
  const keepFirst = (map: Map<string, string>, key: string, id: string): void => {
    if (key.length > 0 && !map.has(key)) map.set(key, id)
  }

  for (const record of index.records.values()) {
    byId.set(normalizeLinkTarget(record.id), record.id)
    keepFirst(byTitle, normalizeLinkTarget(record.title), record.id)
    for (const alias of record.aliases) keepFirst(byAlias, normalizeLinkTarget(alias), record.id)
    const path = record.path.replace(/\.md$/i, '')
    keepFirst(byPath, normalizeLinkTarget(path), record.id)
    keepFirst(byStem, normalizeLinkTarget(path.replace(/^.*\//, '')), record.id)
  }

  return (target: string): string | undefined => {
    const key = normalizeLinkTarget(target)
    if (key.length === 0) return undefined
    return byId.get(key) ?? byTitle.get(key) ?? byAlias.get(key) ?? byPath.get(key) ?? byStem.get(key)
  }
}

/**
 * Resolve `[[wikilink]]` targets to record ids.
 *
 * Unresolvable targets are kept out of `resolvedLinks` so dangling links never
 * look like real relations; `buildLinkGraph` reports them separately.
 */
export function resolveLinks(index: MemoryIndex): Map<string, string[]> {
  const resolve = createLinkResolver(index)
  const resolved = new Map<string, string[]>()
  for (const record of index.records.values()) {
    const targets: string[] = []
    const seen = new Set<string>()
    for (const link of record.links) {
      const targetId = resolve(link)
      if (targetId === undefined || targetId === record.id || seen.has(targetId)) continue
      seen.add(targetId)
      targets.push(targetId)
    }
    resolved.set(record.id, targets)
  }
  return resolved
}

/** Filters that narrow a query. */
export interface QueryFilters {
  types?: string[]
  statuses?: string[]
  tags?: string[]
  /**
   * Allowed read scopes. `undefined` means "no scope restriction" (browsing the
   * vault on disk); an **empty array** means "nothing is readable", which is the
   * fail-closed outcome and must not be confused with `undefined`.
   */
  visibilities?: string[]
  /** Inclusive lower bound on `updatedAt`. */
  since?: string
  /** Exclusive upper bound on `updatedAt`. */
  until?: string
  pinnedOnly?: boolean
  minImportance?: number
  /**
   * Project scope filter. When set, records in this project and global records
   * (no project) match; records from another project do not.
   */
  project?: string
  /** Reference instant for validity windows; absent means "now" for downweighting only. */
  validAt?: string
  /** Include expired/not-yet-valid records (they are always downweighted). */
  includeExpired?: boolean
}

/** Whether a record's validity window contains the instant. */
export function recordValidity(record: Pick<IndexRecord, 'validFrom' | 'validUntil'>, atMs: number): 'valid' | 'upcoming' | 'expired' {
  if (record.validFrom !== undefined) {
    const from = Date.parse(record.validFrom)
    if (!Number.isNaN(from) && from > atMs) return 'upcoming'
  }
  if (record.validUntil !== undefined) {
    const until = Date.parse(record.validUntil)
    if (!Number.isNaN(until) && until <= atMs) return 'expired'
  }
  return 'valid'
}

/** Effective trust for a record: explicit field, else derived from channels. */
export function recordSourceTrust(record: Pick<IndexRecord, 'sourceTrust' | 'sourceChannels'>): 'trusted' | 'external' | 'unknown' {
  if (isSourceTrust(record.sourceTrust)) return record.sourceTrust
  const channels = (record.sourceChannels ?? []).filter((channel): channel is 'desktop' | 'qq' | 'wechat' => channel === 'desktop' || channel === 'qq' || channel === 'wechat')
  return deriveSourceTrust(channels)
}

/** Ranking multiplier for source trust: external memories are demoted, never hidden. */
export function sourceTrustFactor(trust: 'trusted' | 'external' | 'unknown'): number {
  return trust === 'trusted' ? 1 : trust === 'external' ? 0.55 : 0.8
}

export interface QueryInput {
  text?: string
  filters?: QueryFilters
  /** Maximum results. */
  limit?: number
  /** Restrict to these ids (used for scoped recall). */
  onlyIds?: string[]
}

/** One ranked search hit. */
export interface SearchHit {
  record: IndexRecord
  score: number
  /** Human-readable reasons the record matched, for the UI's relevance explanation. */
  reasons: string[]
  /** The matched terms, for highlighting. */
  matchedTerms: string[]
}

export function queryIndex(index: MemoryIndex, input: QueryInput): SearchHit[] {
  const filters = input.filters ?? {}
  const limit = clampLimit(input.limit)
  const terms = input.text !== undefined ? tokenize(input.text) : []
  const only = input.onlyIds !== undefined ? new Set(input.onlyIds) : null

  const candidates = [...index.records.values()].filter((record) => {
    if (only !== null && !only.has(record.id)) return false
    return passesFilters(record, filters)
  })

  const validityNow = filters.validAt !== undefined && !Number.isNaN(Date.parse(filters.validAt))
    ? Date.parse(filters.validAt)
    : Date.now()
  if (terms.length === 0) {
    const ranked = candidates
      .map((record) => {
        const reasons = ['filter match']
        const score = applyProvenanceAndValidity(record, baselineScore(record), validityNow, reasons)
        return { record, score, reasons, matchedTerms: [] }
      })
      .sort(byScoreThenRecency)
    return ranked.slice(0, limit)
  }

  const documentCount = Math.max(1, index.records.size)
  const weights = new Map<string, number>()
  for (const term of terms) {
    const df = index.postings.get(term)?.length ?? 0
    // Inverse document frequency with a floor, so a rare term dominates a common one.
    weights.set(term, Math.log(1 + documentCount / (1 + df)) + 0.5)
  }

  const hits: SearchHit[] = []
  for (const record of candidates) {
    let score = 0
    const matched: string[] = []
    let exactId = false
    const loweredTitle = record.title.toLowerCase()

    for (const term of terms) {
      const weight = record.terms[term]
      if (weight === undefined) continue
      score += weight * (weights.get(term) ?? 0.5)
      matched.push(term)
    }
    if (input.text !== undefined && record.id === input.text.trim()) {
      score += 1000
      exactId = true
    }
    if (input.text !== undefined && loweredTitle === input.text.trim().toLowerCase()) {
      score += 300
      exactId = true
    }
    if (matched.length === 0 && !exactId) continue
    score += baselineScore(record) * 0.02

    const reasons: string[] = []
    if (exactId) reasons.push('精确匹配记忆 ID 或标题')
    if (matched.length > 0) reasons.push(`关键词匹配：${matched.slice(0, 8).join('、')}`)
    const sharedTags = (filters.tags ?? []).filter((tag) => record.tags.includes(tag))
    if (sharedTags.length > 0) reasons.push(`标签匹配：${sharedTags.join('、')}`)
    score = applyProvenanceAndValidity(record, score, validityNow, reasons)

    hits.push({ record, score: round(score), reasons, matchedTerms: matched })
  }

  hits.sort(byScoreThenRecency)
  return hits.slice(0, limit)
}

/** Related memories: explicit links first, then shared tags, then shared terms. */
export function relatedMemories(index: MemoryIndex, id: string, limit = 10): SearchHit[] {
  const source = index.records.get(id)
  if (source === undefined) return []
  const linked = new Set(index.resolvedLinks.get(id) ?? [])
  const sourceTerms = new Set(Object.keys(source.terms))
  const hits: SearchHit[] = []

  for (const record of index.records.values()) {
    if (record.id === id) continue
    const reasons: string[] = []
    let score = 0
    if (linked.has(record.id)) {
      score += 100
      reasons.push('互相链接')
    }
    const sharedTags = record.tags.filter((tag) => source.tags.includes(tag))
    if (sharedTags.length > 0) {
      score += 12 * sharedTags.length
      reasons.push(`共同标签：${sharedTags.slice(0, 5).join('、')}`)
    }
    if (record.type === source.type) {
      score += 3
      reasons.push('同一类别')
    }
    let overlap = 0
    for (const term of Object.keys(record.terms)) {
      if (sourceTerms.has(term)) overlap += 1
    }
    if (overlap > 0) {
      score += Math.min(20, overlap * 0.5)
      if (reasons.length === 0) reasons.push(`内容关键词重合 ${String(overlap)} 项`)
    }
    if (score <= 0) continue
    hits.push({ record, score: round(score), reasons, matchedTerms: [] })
  }
  hits.sort(byScoreThenRecency)
  return hits.slice(0, clampLimit(limit))
}

/** Cheap content fingerprint (FNV-1a, 32-bit, hex) used to skip untouched files. */
export function checksum(content: string): string {
  let hash = 0x811c9dc5
  for (let index = 0; index < content.length; index += 1) {
    hash ^= content.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(16).padStart(8, '0')
}

/**
 * Does a record belong in a query's result set?
 *
 * Exported so the graph channel asks the *same* question. It used to check only
 * visibility, which let a one-hop neighbour from another project into a
 * project-scoped recall — the caller asked for `D:/work/app` and got
 * `其他项目进度` back through a relation.
 */
export function recordPassesFilters(record: IndexRecord, filters: QueryFilters): boolean {
  return passesFilters(record, filters)
}

function passesFilters(record: IndexRecord, filters: QueryFilters): boolean {
  if (filters.types !== undefined && filters.types.length > 0 && !filters.types.includes(record.type)) return false
  if (filters.statuses !== undefined && filters.statuses.length > 0 && !filters.statuses.includes(record.status)) return false
  if (filters.tags !== undefined && filters.tags.length > 0) {
    const has = filters.tags.some((tag) => record.tags.includes(tag))
    if (!has) return false
  }
  if (filters.pinnedOnly === true && !record.pinned) return false
  if (filters.minImportance !== undefined && record.importance < filters.minImportance) return false
  // Project scope includes global records by design. An absent project is not a
  // wildcard here: it means the memory deliberately applies to every project.
  if (filters.project !== undefined && filters.project.trim().length > 0) {
    const wanted = filters.project.trim().toLowerCase()
    const recordProject = record.project?.trim().toLowerCase() ?? ''
    if (recordProject.length > 0 && recordProject !== wanted) return false
  }
  // Read scope. `undefined` means unscoped (vault browsing); an empty array means
  // nothing is readable, which is the fail-closed result and must stay distinct
  // from "no restriction". An unset record value falls back to the restrictive
  // default so a partially migrated vault cannot leak.
  if (filters.visibilities !== undefined) {
    if (filters.visibilities.length === 0) return false
    const recordVisibility = record.visibility ?? DEFAULT_VISIBILITY
    if (!filters.visibilities.includes(recordVisibility)) return false
  }
  if (filters.validAt !== undefined && filters.includeExpired !== true) {
    const at = Date.parse(filters.validAt)
    if (!Number.isNaN(at) && recordValidity(record, at) !== 'valid') return false
  }
  if (filters.since !== undefined) {
    const since = Date.parse(filters.since)
    if (!Number.isNaN(since) && Date.parse(record.updatedAt) < since) return false
  }
  if (filters.until !== undefined) {
    const until = Date.parse(filters.until)
    if (!Number.isNaN(until) && Date.parse(record.updatedAt) >= until) return false
  }
  return true
}

function applyProvenanceAndValidity(record: IndexRecord, score: number, atMs: number, reasons: string[]): number {
  const trust = recordSourceTrust(record)
  if (trust !== 'trusted') {
    reasons.push(`来源可信度：${trust}（已降权）`)
  }
  const validity = recordValidity(record, atMs)
  if (validity === 'expired') reasons.push('有效期已过（历史参考）')
  else if (validity === 'upcoming') reasons.push('尚未生效')
  const validityFactor = validity === 'expired' ? 0.3 : validity === 'upcoming' ? 0.6 : 1
  return score * sourceTrustFactor(trust) * validityFactor
}

function baselineScore(record: IndexRecord): number {
  const ageDays = Math.max(0, (Date.now() - Date.parse(record.updatedAt)) / 86_400_000)
  const recency = 12 / (1 + ageDays / 30)
  const confidence = record.confidence === 'high' ? 6 : record.confidence === 'medium' ? 3 : 0
  const pinned = record.pinned ? 8 : 0
  return round(recency + record.importance * 0.12 + confidence + pinned)
}

function byScoreThenRecency(a: SearchHit, b: SearchHit): number {
  if (b.score !== a.score) return b.score - a.score
  const aTime = Date.parse(a.record.updatedAt)
  const bTime = Date.parse(b.record.updatedAt)
  if (bTime !== aTime) return bTime - aTime
  return a.record.id < b.record.id ? -1 : a.record.id > b.record.id ? 1 : 0
}

function clampLimit(limit: number | undefined): number {
  if (limit === undefined || !Number.isFinite(limit)) return 20
  return Math.max(1, Math.min(500, Math.floor(limit)))
}

function round(value: number): number {
  return Math.round(value * 1000) / 1000
}
