/**
 * Optional local semantic recall.
 *
 * The lexical + graph channels work with zero external services, and that stays
 * the default. When the user explicitly configures a local embedding endpoint
 * (Ollama `/api/embed` or an OpenAI-compatible `/v1/embeddings` server on
 * loopback), this module embeds the query and eligible memories, ranks by cosine
 * similarity, and hands the ranking to the existing RRF fusion as a third
 * channel. A failed provider degrades to lexical + graph; it never blocks recall.
 *
 * The endpoint is restricted to loopback hosts so enabling semantic recall never
 * silently sends memory text to a remote service. Vectors live in a derived
 * cache file (`.dsh-memory/embeddings.json`) keyed by memory checksum and model,
 * so switching models rebuilds it and editing a note re-embeds only that note.
 *
 * @module dsh-longterm-memory/host/core/semantic
 */

import { readTextIfExists, writeFileAtomic } from './fsx.js'
import { recordPassesFilters } from '../../shared/search.js'
import type { IndexRecord, MemoryIndex, QueryFilters } from '../../shared/search.js'

export type SemanticStatus = 'used' | 'disabled' | 'unavailable' | 'failed' | 'timeout'

export interface SemanticConfig {
  enabled: boolean
  endpoint: string
  model: string
}

export interface SemanticRanking {
  ids: string[]
  status: SemanticStatus
  elapsedMs: number
  reason?: string
}

interface CacheEntry {
  checksum: string
  vector: number[]
}

interface EmbeddingCache {
  schemaVersion: 1
  model: string
  entries: Record<string, CacheEntry>
}

const CACHE_SCHEMA_VERSION = 1
const DEFAULT_TIMEOUT_MS = 8_000
const EMBED_BATCH = 16
const MAX_DOCUMENT_CHARS = 1_500
/** Cosine floor: below this a vector match is noise, not evidence. */
export const DEFAULT_SEMANTIC_MIN_SCORE = 0.25

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]'])

export class SemanticError extends Error {
  readonly kind: 'timeout' | 'unavailable' | 'failed'

  constructor(kind: 'timeout' | 'unavailable' | 'failed', message: string) {
    super(message)
    this.name = 'SemanticError'
    this.kind = kind
  }
}

/** A loopback http(s) URL with no embedded credentials. */
export function isLoopbackEndpoint(raw: string): boolean {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return false
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false
  if (url.username.length > 0 || url.password.length > 0) return false
  return LOOPBACK_HOSTS.has(url.hostname.toLowerCase())
}

/** Text sent to the embedding model for one memory. */
export function semanticDocument(record: IndexRecord): string {
  const parts = [record.title, record.tags.join(' '), record.preview]
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
  return parts.join('\n').slice(0, MAX_DOCUMENT_CHARS)
}

export function cosineSimilarity(a: readonly number[], b: readonly number[]): number {
  if (a.length === 0 || a.length !== b.length) return 0
  let dot = 0
  let normA = 0
  let normB = 0
  for (let index = 0; index < a.length; index += 1) {
    const x = a[index] as number
    const y = b[index] as number
    dot += x * y
    normA += x * x
    normB += y * y
  }
  if (normA === 0 || normB === 0) return 0
  return dot / (Math.sqrt(normA) * Math.sqrt(normB))
}

async function embedTexts(
  texts: readonly string[],
  config: SemanticConfig,
  fetchImpl: typeof fetch,
  timeoutMs: number,
): Promise<number[][]> {
  if (texts.length === 0) return []
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  let response: Response
  try {
    response = await fetchImpl(config.endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: config.model, input: texts }),
      signal: controller.signal,
    })
  } catch (error) {
    clearTimeout(timer)
    if (controller.signal.aborted) throw new SemanticError('timeout', 'embedding request timed out')
    throw new SemanticError('unavailable', `embedding request failed: ${error instanceof Error ? error.message : String(error)}`)
  }
  clearTimeout(timer)
  if (!response.ok) throw new SemanticError('failed', `embedding endpoint returned HTTP ${String(response.status)}`)
  let payload: unknown
  try {
    payload = await response.json()
  } catch {
    throw new SemanticError('failed', 'embedding endpoint returned invalid JSON')
  }
  const record = payload !== null && typeof payload === 'object' ? payload as Record<string, unknown> : {}
  const rows: unknown[] | undefined = Array.isArray(record['embeddings'])
    ? record['embeddings'] as unknown[]
    : Array.isArray(record['data'])
      ? (record['data'] as unknown[]).map((item) => (item !== null && typeof item === 'object' ? (item as Record<string, unknown>)['embedding'] : undefined))
      : Array.isArray(record['vector'])
        ? [record['vector']]
        : undefined
  if (rows === undefined || rows.length !== texts.length) {
    throw new SemanticError('failed', `embedding endpoint returned ${String(rows?.length ?? 0)} vectors for ${String(texts.length)} inputs`)
  }
  const vectors: number[][] = []
  for (const row of rows) {
    if (!Array.isArray(row) || row.length === 0 || row.some((value) => typeof value !== 'number' || !Number.isFinite(value))) {
      throw new SemanticError('failed', 'embedding endpoint returned a malformed vector')
    }
    vectors.push(row as number[])
  }
  return vectors
}

async function loadCache(path: string, model: string): Promise<Map<string, CacheEntry>> {
  const raw = await readTextIfExists(path)
  if (raw === null) return new Map()
  try {
    const parsed = JSON.parse(raw) as Partial<EmbeddingCache>
    if (parsed.schemaVersion !== CACHE_SCHEMA_VERSION || parsed.model !== model) return new Map()
    const entries = new Map<string, CacheEntry>()
    for (const [id, entry] of Object.entries(parsed.entries ?? {})) {
      if (entry === null || typeof entry !== 'object') continue
      if (typeof entry.checksum !== 'string' || !Array.isArray(entry.vector)) continue
      if (entry.vector.length === 0 || entry.vector.some((value) => typeof value !== 'number' || !Number.isFinite(value))) continue
      entries.set(id, { checksum: entry.checksum, vector: entry.vector })
    }
    return entries
  } catch {
    return new Map()
  }
}

function roundVector(vector: readonly number[]): number[] {
  return vector.map((value) => Math.round(value * 1_000_000) / 1_000_000)
}

async function saveCache(path: string, model: string, entries: ReadonlyMap<string, CacheEntry>): Promise<void> {
  const payload: EmbeddingCache = {
    schemaVersion: CACHE_SCHEMA_VERSION,
    model,
    entries: Object.fromEntries([...entries.entries()].map(([id, entry]) => [id, { checksum: entry.checksum, vector: entry.vector }])),
  }
  await writeFileAtomic(path, `${JSON.stringify(payload)}\n`)
}

/**
 * Rank eligible memories by cosine similarity to the query.
 *
 * `disabled` is returned only when semantic recall is off; a configured but
 * unreachable endpoint is `unavailable`/`timeout`/`failed` so the Recall Lab can
 * tell the user *why* the channel produced nothing instead of pretending it is
 * absent. Self-healing: only missing or changed notes are embedded.
 */
export async function semanticRanking(input: {
  index: MemoryIndex
  query: string
  config: SemanticConfig
  cachePath: string
  filters: QueryFilters
  limit: number
  fetchImpl?: typeof fetch
  timeoutMs?: number
  minScore?: number
}): Promise<SemanticRanking> {
  const now = () => (typeof performance === 'undefined' ? Date.now() : performance.now())
  const started = now()
  const done = (status: SemanticStatus, ids: string[] = [], reason?: string): SemanticRanking => ({
    ids,
    status,
    elapsedMs: Math.round((now() - started) * 1000) / 1000,
    ...(reason === undefined ? {} : { reason }),
  })

  const query = input.query.trim()
  if (!input.config.enabled) return done('disabled', [], 'not-enabled')
  if (query.length === 0) return done('disabled', [], 'empty-query')
  if (input.config.model.trim().length === 0 || !isLoopbackEndpoint(input.config.endpoint)) {
    return done('unavailable', [], 'not-configured')
  }
  const fetchImpl = input.fetchImpl ?? fetch
  const timeoutMs = input.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const model = input.config.model.trim()

  let entries = await loadCache(input.cachePath, model)
  let cacheDirty = false

  // Prune entries for memories that left the index; a stale id can never rank.
  for (const id of [...entries.keys()]) {
    if (!input.index.records.has(id)) {
      entries.delete(id)
      cacheDirty = true
    }
  }

  const missing: IndexRecord[] = []
  for (const [id, record] of input.index.records) {
    const cached = entries.get(id)
    if (cached === undefined || cached.checksum !== record.checksum) missing.push(record)
  }

  try {
    for (let offset = 0; offset < missing.length; offset += EMBED_BATCH) {
      const batch = missing.slice(offset, offset + EMBED_BATCH)
      const vectors = await embedTexts(batch.map((record) => semanticDocument(record)), input.config, fetchImpl, timeoutMs)
      batch.forEach((record, index) => {
        const vector = vectors[index]
        if (vector !== undefined) {
          entries.set(record.id, { checksum: record.checksum, vector: roundVector(vector) })
          cacheDirty = true
        }
      })
    }
    if (cacheDirty) await saveCache(input.cachePath, model, entries)
    const [queryVector] = await embedTexts([query], input.config, fetchImpl, timeoutMs)
    if (queryVector === undefined) return done('failed', [], 'query-embedding-missing')
    const minScore = input.minScore ?? DEFAULT_SEMANTIC_MIN_SCORE
    const scored: { id: string; score: number }[] = []
    for (const [id, record] of input.index.records) {
      if (!recordPassesFilters(record, input.filters)) continue
      const cached = entries.get(id)
      if (cached === undefined || cached.checksum !== record.checksum) continue
      const score = cosineSimilarity(queryVector, cached.vector)
      if (Number.isFinite(score) && score >= minScore) scored.push({ id, score })
    }
    scored.sort((a, b) => (b.score !== a.score ? b.score - a.score : a.id.localeCompare(b.id)))
    return done('used', scored.slice(0, Math.max(1, input.limit)).map((entry) => entry.id))
  } catch (error) {
    if (cacheDirty) await saveCache(input.cachePath, model, entries).catch(() => undefined)
    if (error instanceof SemanticError) return done(error.kind, [], error.message)
    return done('failed', [], error instanceof Error ? error.message : String(error))
  }
}
