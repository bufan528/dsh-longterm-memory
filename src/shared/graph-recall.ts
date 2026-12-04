/**
 * Graph-aware recall: one bounded hop out of the lexical seeds.
 *
 * The vault already knows which memories are related — the user wrote
 * `[[wikilinks]]`, and the plugin recorded an automatic relation with a reason.
 * Those relations were only ever used to *draw* the graph. This module turns the
 * same data into a second recall channel, under three hard rules:
 *
 * 1. **Only relations that can be pointed at.** A manual link, or an automatic
 *    link that stored a reason. A tag-derived edge is a layout convenience, and an
 *    automatic edge without a reason cannot be explained to the user, so neither
 *    may put a memory in front of the model.
 * 2. **Both endpoints are checked, at traversal time.** `LinkGraphNode` has no
 *    visibility field, so a graph assembled for the management page is not an
 *    authorisation result. Every edge is read from `MemoryIndex.records`, and an
 *    edge with even one unreadable endpoint is dropped before it can leak a
 *    title, an id or a reason.
 * 3. **Bounded and deterministic.** Three seeds, three neighbours each, eight
 *    candidates, one hop. The ranking is a pure function of the input, so two
 *    runs over the same index return the same order.
 *
 * The weights below only order this channel internally. They are never added to a
 * lexical score — the channels are combined by rank (see `recall-fusion.ts`).
 *
 * @module dsh-longterm-memory/shared/graph-recall
 */

import type { IndexRecord, MemoryIndex, QueryFilters } from './search.js'
import { createLinkResolver, recordPassesFilters } from './search.js'

/**
 * Link resolvers, cached per index.
 *
 * `createLinkResolver` builds five lookup maps over every record. That is fine
 * once per rebuild and wasteful once per query, and this function runs on the
 * hot path of every `memory_search`. `builtAt` changes on every rebuild, so a
 * stale resolver cannot be served after the records move.
 */
const RESOLVERS = new WeakMap<MemoryIndex, { builtAt: string; resolve: (target: string) => string | undefined }>()

function resolverFor(index: MemoryIndex): (target: string) => string | undefined {
  const cached = RESOLVERS.get(index)
  if (cached !== undefined && cached.builtAt === index.builtAt) return cached.resolve
  const resolve = createLinkResolver(index)
  RESOLVERS.set(index, { builtAt: index.builtAt, resolve })
  return resolve
}

/** More seeds than this and the expansion stops being "the query's neighbourhood". */
export const GRAPH_RECALL_MAX_SEEDS = 3
/** 0.5.0 is deliberately one hop; multi-hop is evaluated before it ships. */
export const GRAPH_RECALL_MAX_DEPTH = 1
export const GRAPH_RECALL_MAX_NEIGHBORS_PER_SEED = 3
export const GRAPH_RECALL_MAX_CANDIDATES = 8

/** Internal rank weight of one traversed edge. Not a relevance score. */
export const EDGE_WEIGHT_MANUAL = 1
export const EDGE_WEIGHT_AUTO = 0.55

/** A relation that is allowed to participate in recall. */
export interface RecallEdge {
  fromId: string
  toId: string
  kind: 'manual' | 'auto'
  /** Present for automatic edges only; an automatic edge without one is skipped. */
  reason?: string
}

/** One strong lexical hit chosen as the starting point of an expansion. */
export interface GraphSeed {
  id: string
  /** 1-based lexical rank. Used only to weight this seed's contribution. */
  rank: number
  reasons: string[]
}

/** How a candidate was reached. */
export interface GraphTraversal {
  seedId: string
  /** The stored edge, always in its original direction. */
  fromId: string
  toId: string
  kind: 'manual' | 'auto'
  /** `incoming` means the seed is the edge's target and the candidate its source. */
  direction: 'outgoing' | 'incoming'
  reason?: string
}

export interface GraphCandidate {
  id: string
  /** Σ edgeWeight / (seedRank + 1). Orders this channel only. */
  contribution: number
  /** Every edge that reached this candidate, deduplicated per edge. */
  traversals: GraphTraversal[]
}

export interface ExpandGraphInput {
  index: MemoryIndex
  seeds: readonly GraphSeed[]
  /**
   * Read scopes the caller may see. `undefined` = unrestricted (vault browsing);
   * an empty array = nothing is readable.
   */
  visibilities?: readonly string[]
  /** Injection is active-only: a retired record may not act as a stepping stone. */
  activeOnly?: boolean
  /**
   * The query's own filters. A neighbour must satisfy them too: a relation may
   * not widen the scope the caller asked for (project, type, tags, status).
   */
  filters?: QueryFilters
  maxNeighborsPerSeed?: number
  maxCandidates?: number
}

/** A record's visibility, with the same restrictive default the index uses. */
function visibilityOf(record: IndexRecord): string {
  return record.visibility ?? 'desktop-private'
}

function isReadable(record: IndexRecord, visibilities: readonly string[] | undefined): boolean {
  if (visibilities === undefined) return true
  return visibilities.includes(visibilityOf(record))
}

function isUsable(
  record: IndexRecord,
  visibilities: readonly string[] | undefined,
  activeOnly: boolean,
  filters: QueryFilters | undefined,
): boolean {
  if (!isReadable(record, visibilities)) return false
  if (activeOnly && record.status !== 'active') return false
  if (filters !== undefined && !recordPassesFilters(record, filters)) return false
  return true
}

/**
 * Every recall-eligible outgoing edge of the index, in one pass.
 *
 * Built per retrieval call rather than cached on the index: `MemoryIndex` is
 * mutated in place on rebuild, so a cache keyed by the object would go stale
 * silently. The cost is one pass over `records`, not a Markdown rescan.
 */
export function buildRecallEdges(
  index: MemoryIndex,
  visibilities?: readonly string[],
  activeOnly = false,
): RecallEdge[] {
  const resolve = resolverFor(index)
  const edges: RecallEdge[] = []
  /** `from|to` → true when a manual edge already claimed the pair. */
  const claimed = new Set<string>()

  for (const record of index.records.values()) {
    if (!isUsable(record, visibilities, activeOnly, undefined)) continue
    const autoTargets = new Set(record.autoLinks ?? [])
    for (const rawTarget of record.links) {
      const targetId = resolve(rawTarget)
      if (targetId === undefined || targetId === record.id) continue
      const target = index.records.get(targetId)
      // Both endpoints must be readable *here*: an edge into a private memory is
      // not a weaker edge, it is an edge that must not exist for this caller.
      if (target === undefined || !isUsable(target, visibilities, activeOnly, undefined)) continue

      const auto = autoTargets.has(rawTarget)
      if (!auto) {
        const key = `${record.id}|${targetId}`
        claimed.add(key)
        edges.push({ fromId: record.id, toId: targetId, kind: 'manual' })
        continue
      }
      const reason = record.autoLinkReasons?.[rawTarget]?.trim() ?? ''
      // An inferred edge that cannot state why is not evidence. 0.5.0 skips it.
      if (reason.length === 0) continue
      if (claimed.has(`${record.id}|${targetId}`)) continue
      edges.push({ fromId: record.id, toId: targetId, kind: 'auto', reason })
    }
  }
  return edges
}

/** Weight of one edge for this channel's internal ordering. */
export function edgeWeight(edge: { kind: 'manual' | 'auto' }): number {
  return edge.kind === 'manual' ? EDGE_WEIGHT_MANUAL : EDGE_WEIGHT_AUTO
}

/**
 * Expand the seeds by exactly one hop.
 *
 * Neighbours are taken manual-first, then automatic-with-reason, so a seed with
 * many inferred edges cannot crowd out the relation the user wrote by hand.
 * A candidate reached twice keeps all its evidence but counts once in the score —
 * `contribution` sums over distinct edges, and an edge reached from two seeds is
 * still one edge.
 */
export function expandGraphRecall(input: ExpandGraphInput): GraphCandidate[] {
  const seeds = [...input.seeds]
    .filter((seed) => Number.isFinite(seed.rank) && seed.rank > 0)
    .sort((a, b) => (a.rank !== b.rank ? a.rank - b.rank : a.id.localeCompare(b.id)))
    .slice(0, GRAPH_RECALL_MAX_SEEDS)
  if (seeds.length === 0) return []

  const activeOnly = input.activeOnly === true
  const maxNeighbors = Math.max(1, input.maxNeighborsPerSeed ?? GRAPH_RECALL_MAX_NEIGHBORS_PER_SEED)
  const maxCandidates = Math.max(1, input.maxCandidates ?? GRAPH_RECALL_MAX_CANDIDATES)

  const edges = buildRecallEdges(input.index, input.visibilities, activeOnly)
  const outgoing = new Map<string, RecallEdge[]>()
  const incoming = new Map<string, RecallEdge[]>()
  for (const edge of edges) {
    const out = outgoing.get(edge.fromId)
    if (out === undefined) outgoing.set(edge.fromId, [edge])
    else out.push(edge)
    const into = incoming.get(edge.toId)
    if (into === undefined) incoming.set(edge.toId, [edge])
    else into.push(edge)
  }

  const seedIds = new Set(seeds.map((seed) => seed.id))
  /** candidate id → traversals, deduplicated by `from|to|kind`. */
  const evidence = new Map<string, Map<string, GraphTraversal>>()
  /** candidate id → contribution, summed over distinct edges only. */
  const contributions = new Map<string, number>()

  for (const seed of seeds) {
    const seedRecord = input.index.records.get(seed.id)
    if (seedRecord === undefined || !isUsable(seedRecord, input.visibilities, activeOnly, input.filters)) continue

    const manualOut: GraphTraversal[] = []
    const autoOut: GraphTraversal[] = []
    for (const edge of outgoing.get(seed.id) ?? []) {
      const candidate = input.index.records.get(edge.toId)
      if (candidate === undefined || seedIds.has(edge.toId)) continue
      if (!isUsable(candidate, input.visibilities, activeOnly, input.filters)) continue
      const traversal: GraphTraversal = {
        seedId: seed.id,
        fromId: edge.fromId,
        toId: edge.toId,
        kind: edge.kind,
        direction: 'outgoing',
        ...(edge.reason === undefined ? {} : { reason: edge.reason }),
      }
      if (edge.kind === 'manual') manualOut.push(traversal)
      else autoOut.push(traversal)
    }

    const manualIn: GraphTraversal[] = []
    const autoIn: GraphTraversal[] = []
    for (const edge of incoming.get(seed.id) ?? []) {
      const candidate = input.index.records.get(edge.fromId)
      if (candidate === undefined || seedIds.has(edge.fromId)) continue
      if (!isUsable(candidate, input.visibilities, activeOnly, input.filters)) continue
      // The stored direction is preserved: a backlink is reported as `A → B`
      // with `direction: incoming`, never rewritten as `seed → A`.
      const traversal: GraphTraversal = {
        seedId: seed.id,
        fromId: edge.fromId,
        toId: edge.toId,
        kind: edge.kind,
        direction: 'incoming',
        ...(edge.reason === undefined ? {} : { reason: edge.reason }),
      }
      if (edge.kind === 'manual') manualIn.push(traversal)
      else autoIn.push(traversal)
    }

    const ordered = [...manualOut, ...manualIn, ...autoOut, ...autoIn].slice(0, maxNeighbors)
    for (const traversal of ordered) {
      const candidateId = traversal.direction === 'outgoing' ? traversal.toId : traversal.fromId
      const key = `${traversal.fromId}|${traversal.toId}|${traversal.kind}`
      let bucket = evidence.get(candidateId)
      if (bucket === undefined) {
        bucket = new Map<string, GraphTraversal>()
        evidence.set(candidateId, bucket)
      }
      if (bucket.has(key)) continue
      bucket.set(key, traversal)
      const weight = edgeWeight(traversal)
      contributions.set(candidateId, (contributions.get(candidateId) ?? 0) + weight / (seed.rank + 1))
    }
  }

  const candidates: GraphCandidate[] = []
  for (const [id, bucket] of evidence) {
    const traversals = [...bucket.values()]
    candidates.push({
      id,
      contribution: round(contributions.get(id) ?? 0),
      traversals: traversals.sort(compareTraversal),
    })
  }

  candidates.sort((a, b) => {
    if (a.contribution !== b.contribution) return b.contribution - a.contribution
    const aManual = a.traversals.filter((entry) => entry.kind === 'manual').length
    const bManual = b.traversals.filter((entry) => entry.kind === 'manual').length
    if (aManual !== bManual) return bManual - aManual
    const aSeed = Math.min(...a.traversals.map((entry) => seedRankOf(seeds, entry.seedId)))
    const bSeed = Math.min(...b.traversals.map((entry) => seedRankOf(seeds, entry.seedId)))
    if (aSeed !== bSeed) return aSeed - bSeed
    return a.id.localeCompare(b.id)
  })

  return candidates.slice(0, maxCandidates)
}

function seedRankOf(seeds: readonly GraphSeed[], id: string): number {
  return seeds.find((seed) => seed.id === id)?.rank ?? Number.MAX_SAFE_INTEGER
}

/** Deterministic order inside one candidate's evidence list. */
function compareTraversal(a: GraphTraversal, b: GraphTraversal): number {
  if (a.kind !== b.kind) return a.kind === 'manual' ? -1 : 1
  if (a.seedId !== b.seedId) return a.seedId.localeCompare(b.seedId)
  if (a.fromId !== b.fromId) return a.fromId.localeCompare(b.fromId)
  return a.toId.localeCompare(b.toId)
}

function round(value: number): number {
  return Math.round(value * 1000) / 1000
}
