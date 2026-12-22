/**
 * Rank fusion for recall channels.
 *
 * The lexical score, the graph contribution and (later) a cosine similarity live
 * on scales that cannot be added: a BM25-ish sum is tens of points, a graph
 * contribution is a fraction below 2. Adding them lets whichever channel happens
 * to emit large numbers decide the ranking.
 *
 * Reciprocal Rank Fusion ignores the magnitudes and uses only where a candidate
 * placed *inside its own channel*:
 *
 *     rrf(candidate) = Σ  weight(source) / (k + rank(candidate, source))
 *
 * A candidate absent from a channel contributes nothing for that channel, which is
 * exactly right: "graph did not find this" is not negative evidence.
 *
 * @module dsh-longterm-memory/shared/recall-fusion
 */

/** Channels that can contribute candidates. `semantic` is optional and off by default. */
export type RecallChannelName = 'lexical' | 'graph' | 'semantic'

/**
 * `legacy` is the 0.4.1 lexical order exactly; `hybrid` adds the graph channel.
 * Kept here (not in the host module) because the settings contract needs it.
 */
export type RecallStrategy = 'legacy' | 'hybrid'

export interface FusionChannel {
  name: RecallChannelName
  /** Multiplies this channel's contribution. Experimental, set by evaluation. */
  weight: number
  /** Candidate ids, best first. Index 0 is rank 1. */
  ids: readonly string[]
}

export interface FusedCandidate {
  id: string
  /** Fusion score. Only comparable against other candidates from the same call. */
  rrf: number
  /** Channels that produced this candidate, in a fixed display order. */
  channels: RecallChannelName[]
  /** 1-based rank inside each channel that produced it. */
  ranks: Partial<Record<RecallChannelName, number>>
}

/**
 * RRF's smoothing constant. 60 is the classic value, but each channel here keeps
 * only ~8–24 candidates, where a smaller `k` separates the head more. 20 is the
 * default; `k` is an evaluation knob, not a user setting.
 */
export const DEFAULT_RRF_K = 20

/** Channels are always reported in this order so the UI does not shuffle. */
const CHANNEL_ORDER: readonly RecallChannelName[] = ['lexical', 'graph', 'semantic']

/**
 * Fuse channel rankings.
 *
 * `tieBreak` receives candidates that have the same RRF score and the same
 * lexical rank; the caller uses it to apply importance/pinned/recency without this
 * module needing to know what a record is. It must be deterministic.
 */
export function fuseRankings(
  channels: readonly FusionChannel[],
  options: { k?: number; tieBreak?: (a: FusedCandidate, b: FusedCandidate) => number } = {},
): FusedCandidate[] {
  const k = options.k !== undefined && Number.isFinite(options.k) && options.k >= 0 ? options.k : DEFAULT_RRF_K
  const merged = new Map<string, FusedCandidate>()

  for (const channel of channels) {
    const weight = Number.isFinite(channel.weight) ? channel.weight : 1
    if (weight <= 0) continue
    // A channel that repeats an id keeps the better rank only.
    const seen = new Set<string>()
    let rank = 0
    for (const id of channel.ids) {
      rank += 1
      if (seen.has(id)) continue
      seen.add(id)
      const existing = merged.get(id)
      const contribution = weight / (k + rank)
      if (existing === undefined) {
        merged.set(id, {
          id,
          rrf: contribution,
          channels: [channel.name],
          ranks: { [channel.name]: rank },
        })
        continue
      }
      existing.rrf += contribution
      existing.ranks[channel.name] = rank
      if (!existing.channels.includes(channel.name)) existing.channels.push(channel.name)
    }
  }

  const candidates = [...merged.values()]
  for (const candidate of candidates) {
    candidate.rrf = round(candidate.rrf)
    candidate.channels.sort((a, b) => CHANNEL_ORDER.indexOf(a) - CHANNEL_ORDER.indexOf(b))
  }

  candidates.sort((a, b) => {
    if (a.rrf !== b.rrf) return b.rrf - a.rrf
    // A lexical hit outranks a graph-only hit at equal fusion: the channel that
    // read the query itself is the stronger evidence.
    const aLex = a.ranks.lexical ?? Number.MAX_SAFE_INTEGER
    const bLex = b.ranks.lexical ?? Number.MAX_SAFE_INTEGER
    if (aLex !== bLex) return aLex - bLex
    if (options.tieBreak !== undefined) {
      const delta = options.tieBreak(a, b)
      if (delta !== 0) return delta
    }
    return a.id.localeCompare(b.id)
  })
  return candidates
}

function round(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000
}
