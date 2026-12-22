/**
 * The one recall engine.
 *
 * Four entry points need the same answer to "which memories belong in front of
 * the model": the `memory_search` tool, per-step injection, the Recall Lab
 * preview, and any future channel. They must not each grow their own algorithm,
 * so this module is the single place where channels are combined.
 *
 * Pipeline:
 *
 * 1. **lexical** — the existing `queryIndex`, unchanged, as the stable baseline;
 * 2. **seeds** — at most three strong hits (exact id/title first, then lexical
 *    rank), never a baseline-only row that matched nothing;
 * 3. **graph** — one bounded hop out of those seeds (`graph-recall.ts`);
 * 4. **fusion** — rank-based RRF (`recall-fusion.ts`), never a sum of raw scores;
 * 5. **ordering** — deterministic tie-break on fields the caller can verify.
 *
 * Access control is *not* decided here: `visibilities` arrives already decided by
 * the Owner Gate and is only ever narrowed to.
 *
 * @module dsh-longterm-memory/host/core/recall-engine
 */

import type { IndexRecord, MemoryIndex, QueryFilters, SearchHit } from '../../shared/search.js'
import { queryIndex, recordPassesFilters, recordSourceTrust, recordValidity } from '../../shared/search.js'
import {
  expandGraphRecall,
  GRAPH_RECALL_MAX_CANDIDATES,
  GRAPH_RECALL_MAX_SEEDS,
  type GraphSeed,
  type GraphTraversal,
  type RecallEdge,
} from '../../shared/graph-recall.js'
import type {
  RecallTrace,
  RecallTraceMode,
} from '../../shared/recall-trace.js'
import {
  DEFAULT_RRF_K,
  fuseRankings,
  type FusedCandidate,
  type RecallChannelName,
  type RecallStrategy,
} from '../../shared/recall-fusion.js'

/** Weight of the graph channel in the fusion. An evaluation knob, not a setting. */
export const DEFAULT_GRAPH_CHANNEL_WEIGHT = 0.55
/** Weight of the optional local semantic channel. */
export const DEFAULT_SEMANTIC_CHANNEL_WEIGHT = 0.6

export type SemanticChannelStatus = 'used' | 'disabled' | 'unavailable' | 'timeout' | 'failed'

export type { RecallStrategy } from '../../shared/recall-fusion.js'

export interface RecallEngineInput {
  index: MemoryIndex
  query: string
  /** How many candidates to return after fusion. */
  limit: number
  strategy: RecallStrategy
  filters?: QueryFilters
  visibilities?: string[]
  /** Apply the word-level relevance floor (automatic injection must). */
  requireRelevance?: boolean
  /** Injection is active-only. */
  activeOnly?: boolean
  /** Include expired/upcoming records (they stay visibly downweighted). */
  includeExpired?: boolean
  /** Reference instant for validity windows; defaults to now. */
  now?: string
  /** Lexical candidates considered before fusion; the tool's `limit` is separate. */
  poolSize?: number
  rrfK?: number
  graphWeight?: number
  semanticWeight?: number
  /**
   * Pre-computed semantic ranking (best first), produced before this synchronous
   * engine runs. Absent or non-`used` status leaves the semantic channel off; the
   * engine stays pure and never performs I/O.
   */
  semantic?: {
    ids: readonly string[]
    status: SemanticChannelStatus
    elapsedMs?: number
    reason?: string
  }
}

/** Where one candidate came from, for the trace and the UI. */
export interface RecallRelation {
  seedId: string
  fromId: string
  toId: string
  kind: 'manual' | 'auto'
  direction: 'outgoing' | 'incoming'
  reason?: string
}

export interface RecallCandidate {
  hit: SearchHit
  channels: RecallChannelName[]
  rrf: number
  lexicalRank?: number
  graphRank?: number
  semanticRank?: number
  /** Validity state at evaluation time, when the record carries a window. */
  validity?: 'expired' | 'upcoming'
  /** Non-trusted provenance (external/unknown), kept for the trace. */
  trust?: 'external' | 'unknown'
  /** The strongest traversed relation, when the graph channel produced this. */
  relation?: RecallRelation
}

export interface RecallSourceStat {
  name: 'lexical' | 'graph' | 'semantic'
  candidateCount: number
  elapsedMs: number
  status: 'used' | 'disabled' | 'unavailable' | 'timeout' | 'failed'
}

export interface RecallPlan {
  strategy: RecallStrategy
  candidates: RecallCandidate[]
  seeds: GraphSeed[]
  sources: RecallSourceStat[]
  /** Candidates that were ranked but did not fit `limit`. */
  omitted: number
  /** Human-readable reason the graph channel contributed nothing. */
  fallback?: string
  elapsedMs: number
}

/**
 * A hit is "exact" when the query names the record itself — an id or a full
 * title. Those make the best seeds: they cannot be a coincidental overlap.
 */
export function isExactHit(record: IndexRecord, query: string): boolean {
  const trimmed = query.trim().toLowerCase()
  if (trimmed.length === 0) return false
  if (record.id.toLowerCase() === trimmed) return true
  if (record.title.trim().toLowerCase() === trimmed) return true
  return record.aliases.some((alias) => alias.trim().toLowerCase() === trimmed)
}

/** Priority used for the last stable tie-break, before the id. */
function priorityOf(record: IndexRecord): number {
  return (record.pinned ? 1_000 : 0) + record.importance
}

function byRecordPriority(a: IndexRecord, b: IndexRecord): number {
  const delta = priorityOf(b) - priorityOf(a)
  if (delta !== 0) return delta
  const aTime = Date.parse(a.updatedAt)
  const bTime = Date.parse(b.updatedAt)
  if (Number.isFinite(aTime) && Number.isFinite(bTime) && aTime !== bTime) return bTime - aTime
  return a.id.localeCompare(b.id)
}

/**
 * Run the pipeline. Pure with respect to the index: it reads, never writes.
 *
 * `strategy: 'legacy'` skips seeds and graph entirely and returns the lexical
 * order, which is what makes an A/B comparison in the Recall Lab honest.
 */
export function buildRecallPlan(input: RecallEngineInput): RecallPlan {
  // `Date.now()` has 1 ms granularity; a plan on a few hundred memories finishes
  // well inside one tick, and "0.0 ms" reads as "not measured". `performance.now()`
  // is monotonic and sub-millisecond.
  const now = () => (typeof performance === 'undefined' ? Date.now() : performance.now())
  const started = now()
  const strategy: RecallStrategy = input.strategy === 'hybrid' ? 'hybrid' : 'legacy'
  const poolSize = Math.max(1, input.poolSize ?? Math.max(input.limit * 4, 24))

  const scope = input.visibilities === undefined ? {} : { visibilities: input.visibilities }
  const statusFilter: QueryFilters = input.activeOnly === true ? { statuses: ['active'] } : {}
  const filters: QueryFilters = { ...(input.filters ?? {}), ...scope, ...statusFilter }
  if (filters.validAt === undefined) filters.validAt = input.now ?? new Date().toISOString()
  if (filters.includeExpired === undefined) filters.includeExpired = input.includeExpired ?? (input.activeOnly !== true)
  const validityAtMs = Date.parse(filters.validAt)

  const lexicalStart = now()
  let lexical = queryIndex(input.index, { text: input.query, filters, limit: poolSize })
  if (input.requireRelevance === true) {
    lexical = lexical.filter((hit) => isTopicallyRelevantHit(hit))
  }
  const lexicalMs = Math.round(now() - lexicalStart)

  const sources: RecallSourceStat[] = [
    { name: 'lexical', candidateCount: lexical.length, elapsedMs: lexicalMs, status: 'used' },
  ]

  let seeds: GraphSeed[] = []
  let graphCandidates: ReturnType<typeof expandGraphRecall> = []
  let graphMs = 0
  let fallback: string | undefined

  if (strategy === 'hybrid') {
    const graphStart = now()
    seeds = selectSeeds(lexical, input.query)
    if (seeds.length === 0) {
      fallback = 'no-strong-seed'
    } else {
      graphCandidates = expandGraphRecall({
        index: input.index,
        seeds,
        ...(input.visibilities === undefined ? {} : { visibilities: input.visibilities }),
        // The graph may not widen the scope: a neighbour from another project is
        // not a weaker answer, it is an answer the caller did not ask for.
        filters,
        activeOnly: input.activeOnly === true,
        maxCandidates: GRAPH_RECALL_MAX_CANDIDATES,
      })
      if (graphCandidates.length === 0) fallback = 'no-relations'
    }
    graphMs = Math.round(now() - graphStart)
    sources.push({
      name: 'graph',
      candidateCount: graphCandidates.length,
      elapsedMs: graphMs,
      status: 'used',
    })
  } else {
    sources.push({ name: 'graph', candidateCount: 0, elapsedMs: 0, status: 'disabled' })
  }

  const semanticStatus: SemanticChannelStatus = strategy === 'hybrid' && input.semantic !== undefined
    ? input.semantic.status
    : 'disabled'
  const semanticIds = semanticStatus === 'used' && input.semantic !== undefined ? [...input.semantic.ids] : []
  sources.push({
    name: 'semantic',
    candidateCount: semanticIds.length,
    elapsedMs: Math.round(input.semantic?.elapsedMs ?? 0),
    status: semanticStatus,
  })

  const byId = new Map<string, SearchHit>()
  for (const hit of lexical) byId.set(hit.record.id, hit)
  for (const id of semanticIds) {
    if (byId.has(id)) continue
    const record = input.index.records.get(id)
    if (record === undefined || !recordPassesFilters(record, filters)) continue
    byId.set(id, {
      record,
      score: 0,
      reasons: ['语义相似'],
      matchedTerms: [],
    })
  }
  // A graph candidate that the lexical channel also found keeps its lexical hit
  // (which carries matched terms); a graph-only candidate needs a neutral one.
  const graphRank = new Map<string, number>()
  graphCandidates.forEach((candidate, index) => graphRank.set(candidate.id, index + 1))
  for (const candidate of graphCandidates) {
    if (byId.has(candidate.id)) continue
    const record = input.index.records.get(candidate.id)
    if (record === undefined) continue
    byId.set(candidate.id, {
      record,
      score: 0,
      reasons: ['由相关记忆通过关系扩展'],
      matchedTerms: [],
    })
  }

  /**
   * The graph channel's head is the seed itself.
   *
   * Without this, a seed is the only candidate that cannot earn a graph
   * contribution — it is excluded from its own expansion — so any neighbour that
   * also matched lexically would outrank it. That is backwards: a memory that
   * *points at* the answer is not a better answer than the answer. Putting the
   * seeds at the head of the channel states the obvious: the expansion starts
   * here.
   */
  const graphChannelIds = [
    ...seeds.filter((seed) => byId.has(seed.id) || input.index.records.has(seed.id)).map((seed) => seed.id),
    ...graphCandidates.map((candidate) => candidate.id),
  ]

  const semanticRank = new Map<string, number>()
  semanticIds.forEach((id, index) => {
    if (byId.has(id)) semanticRank.set(id, index + 1)
  })

  const fused: FusedCandidate[] = fuseRankings(
    [
      { name: 'lexical', weight: 1, ids: lexical.map((hit) => hit.record.id) },
      {
        name: 'graph',
        weight: input.graphWeight ?? DEFAULT_GRAPH_CHANNEL_WEIGHT,
        ids: graphChannelIds,
      },
      {
        name: 'semantic',
        weight: input.semanticWeight ?? DEFAULT_SEMANTIC_CHANNEL_WEIGHT,
        ids: [...semanticRank.keys()],
      },
    ],
    {
      k: input.rrfK ?? DEFAULT_RRF_K,
      tieBreak: (a, b) => {
        const ra = byId.get(a.id)?.record
        const rb = byId.get(b.id)?.record
        if (ra === undefined || rb === undefined) return 0
        return byRecordPriority(ra, rb)
      },
    },
  )

  const relationOf = new Map<string, RecallRelation>()
  for (const candidate of graphCandidates) {
    const best = candidate.traversals[0]
    if (best === undefined) continue
    relationOf.set(candidate.id, toRelation(best))
  }

  const all: RecallCandidate[] = []
  for (const entry of fused) {
    const hit = byId.get(entry.id)
    if (hit === undefined) continue
    const relation = relationOf.get(entry.id)
    const validity = recordValidity(hit.record, validityAtMs)
    const trust = recordSourceTrust(hit.record)
    all.push({
      hit,
      channels: entry.channels,
      rrf: entry.rrf,
      ...(entry.ranks.lexical === undefined ? {} : { lexicalRank: entry.ranks.lexical }),
      ...(entry.ranks.graph === undefined ? {} : { graphRank: entry.ranks.graph }),
      ...(entry.ranks.semantic === undefined ? {} : { semanticRank: entry.ranks.semantic }),
      ...(validity === 'valid' ? {} : { validity }),
      ...(relation === undefined ? {} : { relation }),
      ...(trust === 'trusted' ? {} : { trust }),
    })
  }

  const limit = Math.max(1, input.limit)
  return {
    strategy,
    candidates: all.slice(0, limit),
    seeds,
    sources,
    omitted: Math.max(0, all.length - limit),
    ...(fallback === undefined ? {} : { fallback }),
    elapsedMs: Math.round((now() - started) * 1000) / 1000,
  }
}

/**
 * Seeds are the top lexical hits, exact matches first.
 *
 * A hit that matched only on baseline importance (`filter match`, no terms) can
 * never be a seed: it is not evidence that the query is about that memory.
 */
export function selectSeeds(lexical: readonly SearchHit[], query: string): GraphSeed[] {
  const eligible = lexical.filter((hit) => (hit.matchedTerms ?? []).length > 0 && isTopicallyRelevantHit(hit))
  const ranked = eligible.map((hit, index) => ({ hit, rank: index + 1 }))
  ranked.sort((a, b) => {
    const aExact = isExactHit(a.hit.record, query) ? 0 : 1
    const bExact = isExactHit(b.hit.record, query) ? 0 : 1
    if (aExact !== bExact) return aExact - bExact
    return a.rank - b.rank
  })
  return ranked.slice(0, GRAPH_RECALL_MAX_SEEDS).map((entry) => ({
    id: entry.hit.record.id,
    rank: entry.rank,
    reasons: entry.hit.reasons,
  }))
}

/**
 * The same floor `retrieval.isTopicallyRelevant` applies, re-exported here so the
 * engine has no dependency on the presentation module.
 */
export function isTopicallyRelevantHit(hit: SearchHit): boolean {
  const terms = hit.matchedTerms ?? []
  if (terms.length === 0) return false
  for (const term of terms) {
    if (term.length >= 2) return true
    if (!isCjk(term)) return true
  }
  return false
}

function isCjk(text: string): boolean {
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0
    if (code >= 0x3040 && code <= 0x30ff) return true
    if (code >= 0x3400 && code <= 0x4dbf) return true
    if (code >= 0x4e00 && code <= 0x9fff) return true
    if (code >= 0xf900 && code <= 0xfaff) return true
    if (code >= 0xac00 && code <= 0xd7af) return true
  }
  return false
}

/**
 * Turn a plan plus the block that was actually rendered into a trace.
 *
 * `includedIds` must come from the render result, not from the plan: the renderer
 * is the only thing that knows which candidates survived the token budget. A trace
 * that computed its own "included" list would be a second, disagreeing answer to
 * the one question traces exist to answer.
 */
export function toRecallTrace(
  plan: RecallPlan,
  options: {
    mode: RecallTraceMode
    includedIds: readonly string[]
    usedTokens: number
    budgetTokens: number
    id: string
    at?: string
    /**
     * Display title for an id. Only called for ids the plan already returned, so
     * it can never surface a record outside the caller's read scope.
     */
    titleOf?: (id: string) => string | undefined
  },
): RecallTrace {
  const title = (id: string): { title?: string } => {
    const value = options.titleOf?.(id)
    return value === undefined || value.length === 0 ? {} : { title: value }
  }
  const included = new Set(options.includedIds)
  return {
    id: options.id,
    at: options.at ?? new Date().toISOString(),
    mode: options.mode,
    strategy: plan.strategy,
    sources: plan.sources.map((source) => ({ ...source })),
    seeds: plan.seeds.map((seed) => ({
      memoryId: seed.id,
      rank: seed.rank,
      reasons: [...seed.reasons],
      ...title(seed.id),
    })),
    candidates: plan.candidates.map((candidate, index) => ({
      memoryId: candidate.hit.record.id,
      ...title(candidate.hit.record.id),
      rank: index + 1,
      channels: [...candidate.channels],
      rrf: candidate.rrf,
      ...(candidate.validity === undefined ? {} : { validity: candidate.validity }),
      ...(candidate.trust === undefined ? {} : { sourceTrust: candidate.trust }),
      ...(candidate.relation === undefined ? {} : { relation: candidate.relation }),
      included: included.has(candidate.hit.record.id),
      ...(included.has(candidate.hit.record.id) ? {} : { excludedReason: 'token-budget' }),
    })),
    includedIds: [...options.includedIds],
    omittedCount: plan.omitted,
    usedTokens: options.usedTokens,
    budgetTokens: options.budgetTokens,
    elapsedMs: plan.elapsedMs,
    ...(plan.fallback === undefined ? {} : { fallback: plan.fallback }),
  }
}

function toRelation(traversal: GraphTraversal): RecallRelation {
  return {
    seedId: traversal.seedId,
    fromId: traversal.fromId,
    toId: traversal.toId,
    kind: traversal.kind,
    direction: traversal.direction,
    ...(traversal.reason === undefined ? {} : { reason: traversal.reason }),
  }
}

export type { RecallEdge }
