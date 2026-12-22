/**
 * Recall Trace: what the retriever actually did, in a shape the page can render.
 *
 * Deliberately narrow. It records *which memories* and *why*, never the question:
 * an unsalted hash of a short personal query is reversible by dictionary, so a
 * "privacy-preserving" query field would be worse than no field at all. What is
 * kept is what the user can already see in the result list plus the channel
 * bookkeeping needed to explain it.
 *
 * Traces live in the Host process only, in a bounded ring. Restarting DSH clears
 * them; memories and history are untouched.
 *
 * @module dsh-longterm-memory/shared/recall-trace
 */

import type { RecallStrategy } from './recall-fusion.js'

export type RecallTraceMode = 'preview' | 'injection' | 'tool'

export type RecallSourceStatus = 'used' | 'disabled' | 'unavailable' | 'timeout' | 'failed'

export interface RecallTraceSource {
  name: 'lexical' | 'graph' | 'semantic'
  candidateCount: number
  elapsedMs: number
  status: RecallSourceStatus
}

export interface RecallTraceSeed {
  memoryId: string
  /** Display title. Only ever set for a memory inside the caller's read scope. */
  title?: string
  rank: number
  reasons: string[]
}

/** One traversed relation, always in its stored direction. */
export interface RecallTraceRelation {
  fromId: string
  toId: string
  kind: 'manual' | 'auto'
  direction: 'outgoing' | 'incoming'
  reason?: string
  /** The seed this relation was expanded from. */
  seedId: string
}

export interface RecallTraceCandidate {
  memoryId: string
  /** Display title. Only ever set for a memory inside the caller's read scope. */
  title?: string
  /** 1-based position in the final ordering. */
  rank: number
  channels: string[]
  rrf: number
  /** Set when the recorded validity window was expired/upcoming at evaluation time. */
  validity?: 'expired' | 'upcoming'
  /** Set when provenance is external/unknown and the candidate was downweighted. */
  sourceTrust?: 'external' | 'unknown'
  relation?: RecallTraceRelation
  /** False means it was ranked but did not fit the budget or the limit. */
  included: boolean
  /** Why it is not in the block, in machine-readable form. */
  excludedReason?: string
}

export interface RecallTrace {
  /** Random per request; never derived from the query. */
  id: string
  at: string
  mode: RecallTraceMode
  strategy: RecallStrategy
  sources: RecallTraceSource[]
  seeds: RecallTraceSeed[]
  candidates: RecallTraceCandidate[]
  includedIds: string[]
  omittedCount: number
  usedTokens: number
  budgetTokens: number
  elapsedMs: number
  /** Set when a channel produced nothing, e.g. `no-strong-seed`. */
  fallback?: string
}

/** How many traces one Host process keeps. Bounded on purpose. */
export const RECALL_TRACE_LIMIT = 20
/** The most a client may ask for. */
export const RECALL_TRACE_MAX_REQUEST = 20

/** Trim a trace list request to the documented bound. */
export function clampTraceLimit(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 8
  return Math.max(1, Math.min(RECALL_TRACE_MAX_REQUEST, Math.trunc(value)))
}
