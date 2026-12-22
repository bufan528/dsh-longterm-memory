#!/usr/bin/env node
/**
 * eval-recall.mjs — the fixed Chinese retrieval evaluation (DSH Memory
 * Evaluation v1).
 *
 * Builds an in-memory index from `tests/fixtures/recall-eval/memories.json`, runs
 * every annotated query in `queries.jsonl` through the real pipeline, and reports
 * the metrics that decide whether `hybrid` may be a default:
 *
 *   Recall@1/3/5 · MRR · nDCG@5 · Precision@5 · noise injection · stale injection
 *   · scope leakage · tokens · latency
 *
 * Nothing here touches a real vault, a real DSH profile, or the network. The
 * fixture is synthetic and committed, so two runs on two machines compare the same
 * thing.
 *
 * Usage:
 *   npm run eval:recall            # table for legacy vs hybrid
 *   npm run eval:recall -- --json  # machine-readable result on stdout
 *   npm run eval:recall -- --k 60  # compare with a different RRF constant
 */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import {
  deriveIndex,
  emptyIndex,
  fieldTokens,
  termWeights,
} from '../lib/shared/search.js'
import { buildRecallPlan } from '../lib/host/core/recall-engine.js'
import { renderRecallBlock } from '../lib/shared/recall.js'

const args = process.argv.slice(2)
const asJson = args.includes('--json')
const kFlag = args.indexOf('--k')
const rrfK = kFlag >= 0 ? Number(args[kFlag + 1]) : undefined
const asGate = args.includes('--gate')
const flagValue = (name) => { const index = args.indexOf(name); return index >= 0 ? args[index + 1] : undefined }
const memoriesFile = flagValue('--memories') ?? 'tests/fixtures/recall-eval/memories.json'
const queriesFile = flagValue('--queries') ?? 'tests/fixtures/recall-eval/queries.jsonl'

const ROOT = process.cwd()
const memories = JSON.parse(readFileSync(resolve(ROOT, memoriesFile), 'utf8'))
const queries = readFileSync(resolve(ROOT, queriesFile), 'utf8')
  .split('\n')
  .filter((line) => line.trim().length > 0)
  .map((line) => JSON.parse(line))

const BUDGET_TOKENS = 600
const MAX_ITEMS = 8

function buildIndex() {
  const index = emptyIndex('/eval')
  for (const memory of memories) {
    const tokens = fieldTokens({
      title: memory.title,
      aliases: memory.aliases ?? [],
      tags: memory.tags ?? [],
      summary: memory.preview,
      body: memory.preview,
    })
    index.records.set(memory.id, {
      id: memory.id,
      path: `eval/${memory.id}.md`,
      type: memory.type,
      status: memory.status ?? 'active',
      title: memory.title,
      tags: memory.tags ?? [],
      aliases: memory.aliases ?? [],
      confidence: memory.confidence ?? 'high',
      importance: memory.importance ?? 50,
      pinned: memory.pinned === true,
      visibility: memory.visibility ?? 'shared',
      ...(memory.sourceChannels === undefined ? {} : { sourceChannels: memory.sourceChannels }),
      ...(memory.sourceTrust === undefined ? {} : { sourceTrust: memory.sourceTrust }),
      ...(memory.validFrom === undefined ? {} : { validFrom: memory.validFrom }),
      ...(memory.validUntil === undefined ? {} : { validUntil: memory.validUntil }),
      ...(memory.project === undefined ? {} : { project: memory.project }),
      createdAt: '2026-11-01T00:00:00.000Z',
      updatedAt: memory.updatedAt ?? '2026-11-20T10:00:00.000Z',
      preview: memory.preview,
      terms: termWeights(tokens),
      links: memory.links ?? [],
      ...(memory.autoLinks === undefined || memory.autoLinks.length === 0 ? {} : { autoLinks: memory.autoLinks }),
      ...(memory.autoLinkReasons === undefined ? {} : { autoLinkReasons: memory.autoLinkReasons }),
      size: 1,
      mtimeMs: 0,
      checksum: 'eval',
    })
  }
  deriveIndex(index)
  return index
}

const index = buildIndex()

/**
 * Run one query exactly the way injection would: active-only, relevance floor,
 * rendered into the real token budget, and the rendered order is the answer.
 */
function runOne(query, strategy) {
  const started = process.hrtime.bigint()
  const plan = buildRecallPlan({
    index,
    query: query.query,
    limit: MAX_ITEMS,
    strategy,
    visibilities: query.expectedVisibility,
    activeOnly: true,
    requireRelevance: true,
    poolSize: 32,
    ...(rrfK === undefined ? {} : { rrfK }),
  })
  const rendered = renderRecallBlock(
    plan.candidates.map((candidate) => candidate.hit),
    { budgetTokens: BUDGET_TOKENS, maxItems: MAX_ITEMS, purpose: 'evaluation', includePreview: true },
  )
  const elapsedMs = Number(process.hrtime.bigint() - started) / 1e6
  const ordered = rendered.includedIds
    .map((id) => index.records.get(id))
    .filter((record) => record !== undefined)
  return {
    ids: rendered.includedIds,
    records: ordered,
    planCandidates: new Map(plan.candidates.map((candidate) => [candidate.hit.record.id, candidate])),
    usedTokens: rendered.usedTokens,
    omitted: plan.omitted,
    fallback: plan.fallback,
    channels: plan.sources.filter((source) => source.status === 'used').map((source) => source.name),
    elapsedMs,
  }
}

function ndcgAt5(rankedIds, good, required) {
  const dcg = rankedIds.slice(0, 5).reduce((sum, id, position) => {
    if (!good.has(id)) return sum
    const gain = required.has(id) ? 2 : 1
    return sum + (Math.pow(2, gain) - 1) / Math.log2(position + 2)
  }, 0)
  const ideal = [...required, ...good].slice(0, 5).reduce((sum, id, position) => {
    const gain = required.has(id) ? 2 : 1
    return sum + (Math.pow(2, gain) - 1) / Math.log2(position + 2)
  }, 0)
  return ideal === 0 ? 1 : dcg / ideal
}

function evaluate(strategy) {
  const rows = []
  for (const query of queries) {
    const result = runOne(query, strategy)
    const required = new Set(query.requiredIds)
    const good = new Set([...query.requiredIds, ...query.acceptableIds])
    const planCandidates = result.planCandidates
    const forbidden = new Set(query.forbiddenIds)
    const scope = new Set(query.expectedVisibility)

    const top = (n) => result.ids.slice(0, n)
    const recallAt = (n) =>
      required.size === 0 ? 1 : top(n).filter((id) => required.has(id)).length / required.size
    const firstHit = result.ids.findIndex((id) => good.has(id))
    const mrr = required.size === 0 && good.size === 0 ? 1 : firstHit >= 0 ? 1 / (firstHit + 1) : 0
    const relevantIn5 = top(5).filter((id) => good.has(id)).length
    const precision5 = good.size === 0 ? 1 : relevantIn5 / Math.min(5, good.size)

    // The P0 floor only promises that a *single* CJK character is not a match.
    // A two-character coincidence (技术, 作用) is a different, harder problem, so
    // it is reported separately instead of being lumped into one "noise" number.
    const singleCharOnly = result.ids.filter((id) => {
      const hit = planCandidates.get(id)
      const terms = hit?.hit.matchedTerms ?? []
      return terms.length > 0 && terms.every((term) => [...term].length === 1 && isCjk(term))
    })

    const leaked = result.ids.filter((id) => {
      const record = index.records.get(id)
      return record !== undefined && !scope.has(record.visibility ?? 'shared')
    })
    const nonActive = result.ids.filter((id) => {
      const record = index.records.get(id)
      return record !== undefined && record.status !== 'active'
    })
    const forbiddenHit = result.ids.filter((id) => forbidden.has(id))

    rows.push({
      id: query.id,
      category: query.category,
      answerable: query.answerable,
      recall1: recallAt(1),
      recall3: recallAt(3),
      recall5: recallAt(5),
      mrr,
      ndcg5: ndcgAt5(result.ids, good, required),
      precision5,
      hits: result.ids.length,
      usedTokens: result.usedTokens,
      elapsedMs: result.elapsedMs,
      leaked: leaked.length,
      singleCharOnly: singleCharOnly.length,
      nonActive: nonActive.length,
      forbiddenHit: forbiddenHit.length,
      fallback: result.fallback,
    })
  }

  const byCategory = {}
  for (const row of rows) {
    const bucket = (byCategory[row.category] ??= {
      count: 0, recall5: 0, mrr: 0, precision5: 0, noise: 0, forbidden: 0,
    })
    bucket.count += 1
    bucket.recall5 += row.recall5
    bucket.mrr += row.mrr
    bucket.precision5 += row.precision5
    if (row.category === 'cjk_noise' && row.hits > 0) bucket.noise += 1
    bucket.forbidden += row.forbiddenHit
  }
  for (const bucket of Object.values(byCategory)) {
    bucket.recall5 = round(bucket.recall5 / bucket.count)
    bucket.mrr = round(bucket.mrr / bucket.count)
    bucket.precision5 = round(bucket.precision5 / bucket.count)
  }

  const mean = (pick) => round(rows.reduce((sum, row) => sum + pick(row), 0) / rows.length)
  const p95 = (pick) => {
    const sorted = rows.map(pick).sort((a, b) => a - b)
    return round(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0)
  }
  const answerable = rows.filter((row) => row.answerable)
  const unanswerable = rows.filter((row) => !row.answerable)
  const noiseRows = rows.filter((row) => row.category === 'cjk_noise')

  return {
    strategy,
    queries: rows.length,
    recall1: mean((row) => row.recall1),
    recall3: mean((row) => row.recall3),
    recall5: mean((row) => row.recall5),
    mrr: mean((row) => row.mrr),
    ndcg5: mean((row) => row.ndcg5),
    precision5: mean((row) => row.precision5),
    answerableMrr: round(answerable.reduce((sum, row) => sum + row.mrr, 0) / Math.max(1, answerable.length)),
    singleCharNoise: noiseRows.reduce((sum, row) => sum + row.singleCharOnly, 0),
    noiseAnyHitRate: round(noiseRows.filter((row) => row.hits > 0).length / Math.max(1, noiseRows.length)),
    abstentionAccuracy: round(
      unanswerable.filter((row) => row.hits === 0).length / Math.max(1, unanswerable.length),
    ),
    staleInjection: rows.reduce((sum, row) => sum + row.nonActive, 0),
    scopeLeakage: rows.reduce((sum, row) => sum + row.leaked, 0),
    forbiddenHits: rows.reduce((sum, row) => sum + row.forbiddenHit, 0),
    tokensMean: mean((row) => row.usedTokens),
    tokensP95: p95((row) => row.usedTokens),
    latencyMean: round(rows.reduce((sum, row) => sum + row.elapsedMs, 0) / rows.length),
    latencyP95: p95((row) => row.elapsedMs),
    byCategory,
  }
}

function isCjk(text) {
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

function round(value) {
  return Math.round(value * 1000) / 1000
}

const legacy = evaluate('legacy')
const hybrid = evaluate('hybrid')


/** Committed regression gates for the default Chinese fixture. External fixtures can use --json. */
function evaluateGates() {
  return [
    { name: 'hybrid Recall@5 >= 0.90', ok: hybrid.recall5 >= 0.9, detail: hybrid.recall5 },
    { name: 'hybrid MRR >= 0.85', ok: hybrid.mrr >= 0.85, detail: hybrid.mrr },
    { name: 'hybrid Precision@5 >= 0.80', ok: hybrid.precision5 >= 0.8, detail: hybrid.precision5 },
    { name: 'hybrid Recall@5 >= legacy', ok: hybrid.recall5 >= legacy.recall5, detail: legacy.recall5 },
    { name: 'hybrid MRR >= legacy - 0.01', ok: hybrid.mrr >= legacy.mrr - 0.01, detail: legacy.mrr },
    { name: 'no stale injection', ok: hybrid.staleInjection === 0 && legacy.staleInjection === 0, detail: hybrid.staleInjection },
    { name: 'no scope leakage', ok: hybrid.scopeLeakage === 0 && legacy.scopeLeakage === 0, detail: hybrid.scopeLeakage },
    { name: 'no forbidden hits', ok: hybrid.forbiddenHits === 0 && legacy.forbiddenHits === 0, detail: hybrid.forbiddenHits },
    { name: 'no single-char noise', ok: hybrid.singleCharNoise === 0 && legacy.singleCharNoise === 0, detail: hybrid.singleCharNoise },
    { name: 'noise queries with any hit <= 0.35', ok: hybrid.noiseAnyHitRate <= 0.35, detail: hybrid.noiseAnyHitRate },
  ]
}

if (asGate) {
  const gates = evaluateGates()
  for (const gate of gates) console.log(`${gate.ok ? 'PASS' : 'FAIL'}  ${gate.name} (got ${String(gate.detail)})`)
  const failed = gates.filter((gate) => !gate.ok)
  if (failed.length > 0) {
    console.error(`eval gate failed: ${failed.length} check(s)`)
    process.exitCode = 1
  } else {
    console.log('eval gate: OK')
  }
}

if (asJson) {
  process.stdout.write(`${JSON.stringify({ rrfK: rrfK ?? 20, legacy, hybrid }, null, 2)}\n`)
} else {
  const rows = [
    ['Recall@1', legacy.recall1, hybrid.recall1],
    ['Recall@3', legacy.recall3, hybrid.recall3],
    ['Recall@5', legacy.recall5, hybrid.recall5],
    ['MRR', legacy.mrr, hybrid.mrr],
    ['nDCG@5', legacy.ndcg5, hybrid.ndcg5],
    ['Precision@5', legacy.precision5, hybrid.precision5],
    ['Single-char noise hits', legacy.singleCharNoise, hybrid.singleCharNoise],
    ['Noise queries w/ any hit', legacy.noiseAnyHitRate, hybrid.noiseAnyHitRate],
    ['Abstention accuracy', legacy.abstentionAccuracy, hybrid.abstentionAccuracy],
    ['Stale injection (count)', legacy.staleInjection, hybrid.staleInjection],
    ['Scope leakage (count)', legacy.scopeLeakage, hybrid.scopeLeakage],
    ['Forbidden hits (count)', legacy.forbiddenHits, hybrid.forbiddenHits],
    ['Tokens mean', legacy.tokensMean, hybrid.tokensMean],
    ['Tokens p95', legacy.tokensP95, hybrid.tokensP95],
    ['Latency mean (ms)', legacy.latencyMean, hybrid.latencyMean],
    ['Latency p95 (ms)', legacy.latencyP95, hybrid.latencyP95],
  ]
  const header = `metric`.padEnd(26) + `legacy`.padStart(10) + `hybrid`.padStart(10) + `delta`.padStart(10)
  console.log(`\nDSH Memory Evaluation v1 — ${String(queries.length)} queries, ${String(memories.length)} memories, RRF k=${String(rrfK ?? 20)}\n`)
  console.log(header)
  console.log('-'.repeat(header.length))
  for (const [label, left, right] of rows) {
    const delta = Math.round((right - left) * 1000) / 1000
    const sign = delta > 0 ? '+' : ''
    console.log(String(label).padEnd(26) + String(left).padStart(10) + String(right).padStart(10) + `${sign}${String(delta)}`.padStart(10))
  }
  console.log('\nPer category (Recall@5 / MRR):')
  for (const [category, bucket] of Object.entries(hybrid.byCategory)) {
    const base = legacy.byCategory[category]
    console.log(
      `  ${category.padEnd(22)} n=${String(bucket.count).padStart(2)}  ` +
        `legacy ${String(base.recall5).padStart(5)}/${String(base.mrr).padStart(5)}  ` +
        `hybrid ${String(bucket.recall5).padStart(5)}/${String(bucket.mrr).padStart(5)}`,
    )
  }
  console.log('')
}
