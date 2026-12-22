# Graph-aware recall and the Recall Lab (0.5.0)

> One sentence: 0.5.0 makes the memory graph participate in retrieval, fuses the
> channels by rank instead of by score, and shows the user why each memory was
> returned — with a fixed evaluation that proves the change helped.

## 1. What changed, and what deliberately did not

| | 0.4.x | 0.5.0 |
|---|---|---|
| Channels | lexical only | lexical + one-hop graph |
| Fusion | none | Reciprocal Rank Fusion by rank |
| Explanation | matched terms | matched terms + seed + relation + budget outcome |
| Evaluation | none committed | 59 memories / 60 annotated questions (expanded later to 80 / 82; see §5) |
| Storage | Markdown + derived index | unchanged |
| Access control | Owner Gate + visibilities | unchanged, and graph expansion checks **both** endpoints |
| Default recall budget | 600 tokens / 8 items | unchanged |

Nothing here introduces a database, an embedding model, a network call, or a new
first-level tab. The graph is a **navigation** channel: Markdown stays the only
source of truth, and a relation only decides *which* memories to consider, never
what they say.

## 2. The pipeline

```
query ──► lexical (queryIndex, unchanged)
             │
             ├─► seeds      ≤3 strong hits, exact id/title first
             │      │
             │      └─► graph   1 hop, ≤3 neighbours/seed, ≤8 candidates
             │
             └─► RRF fusion  Σ weight / (k + rank)
                        │
                        └─► token budget + maxItems ─► prompt
                                                     └─► trace
```

Three rules make this safe to run on every turn:

1. **Filter first, expand second.** `visibilities` arrives decided by the Owner
   Gate. Every edge is read from `MemoryIndex.records` and **both** endpoints are
   checked before the edge exists for this caller. An edge to a memory the caller
   cannot read is not a weak edge — it is not an edge.
2. **Only relations that can be explained.** A manual `[[wikilink]]`, or an
   automatic relation that stored a reason. A tag-derived edge is a layout
   convenience and an unreasoned inference is unverifiable; neither may put text in
   front of the model.
3. **Bounded and deterministic.** One hop. The ranking is a pure function of the
   index and the query, so the same input returns the same order on every run.

### Why RRF and not a weighted sum

A lexical score is tens of points, a graph contribution is a fraction below 2, and
a cosine similarity is between 0 and 1. Adding them lets whichever channel happens
to emit large numbers decide the ranking. RRF only uses *rank within a channel*:

```
rrf(candidate) = Σ  weight(channel) / (k + rank(candidate, channel))
```

Initial weights: lexical `1.0`, graph `0.55`, `k = 20`. These are evaluation
knobs, not user settings — `k = 20` and `k = 60` produce identical results on the
committed fixture, because each channel keeps only 8–24 candidates.

### The graph channel's head is the seed

A seed cannot be its own neighbour, so without care it is the only candidate that
earns no graph contribution — and any neighbour that also matched lexically would
outrank it. That is backwards: a memory that *points at* the answer is not a better
answer than the answer. Seeds therefore occupy the head of the graph channel.

## 3. Where the engine is used

| Entry point | Strategy | Why |
|---|---|---|
| `memory_search` tool | hybrid | the model's on-demand lookup; a tool call costs no per-turn tokens |
| Per-step injection (`enablePerStepRecall`, default off) | hybrid | same engine, active-only, relevance floor, checksum verified |
| Recall Lab preview | user picks legacy / hybrid | side-by-side comparison on the same vault |
| Management search (`search` RPC) | **lexical, unchanged** | a person browsing expects the 0.4.1 list |

`recallStrategy: 'legacy' | 'hybrid'` (default `hybrid`) is the one-way rollback:
setting it to `legacy` reproduces 0.4.1 exactly, which is also how the evaluation
produces its baseline.

### Optional semantic channel

Semantic recall is off by default. Enable `semanticSearch` and set a loopback
`embeddingEndpoint` plus `embeddingModel` (Ollama `/api/embed` or an
OpenAI-compatible `/v1/embeddings` server). The query and eligible memories are
embedded locally, ranked by cosine similarity with a noise floor, and fused as a
third RRF channel (`semantic`, weight 0.6). Vectors are cached in
`.dsh-memory/embeddings.json` keyed by checksum and model. Any failure reports its
status in the trace and leaves lexical + graph ranking intact.

## 4. Recall Trace

Every retrieval that reaches the engine writes one trace into a bounded,
process-local ring (20 entries, newest first). It contains channel statistics, the
seeds, the ranked candidates with their relation, and the ids that actually entered
the block — and **not** the question.

That last part is deliberate. An unsalted hash of a short personal query is
reversible by dictionary, so a "privacy-preserving" query field would be worse than
no field at all. The trace also never stores the session id, the owner id or a
vault path, and a request the Owner Gate denied never produces one.

Traces are cleared on restart. They are exposed only through the existing
loopback/Origin-protected RPC:

- `previewRecall` returns `{ text, usedTokens, includedIds, omitted, trace }`;
- `recallTraceList { limit }` returns at most 20, newest first. A client cannot ask
  for another session's traces because there is nothing to ask with.

### Preview is not runtime

The Recall Lab's preview runs at vault level with the scopes a desktop session
would have. It is **not** what a QQ or desktop session actually saw: that requires
a real Owner Gate decision. The panel says so, and lists real injections separately
under 运行时记录.

## 5. Evaluation: DSH Memory Evaluation v1

```bash
npm run eval:recall            # legacy vs hybrid table
npm run eval:recall -- --json  # machine-readable
npm run eval:recall -- --k 60  # RRF constant comparison
npm run eval:recall:gate       # CI gate (exits non-zero on any failed check)
node scripts/eval-recall.mjs --memories <file> --queries <file> --json
```

`--memories` / `--queries` accept any fixture in the same JSON / JSONL shape, so an
external benchmark (for example a LongMemEval or LoCoMo subset converted to
`requiredIds` / `acceptableIds` / `forbiddenIds` / `expectedVisibility`) can be run
against the same pipeline. The committed Chinese fixture is the default gate.

The fixture is committed and synthetic:

- `tests/fixtures/recall-eval/memories.json` — 80 memories across profile,
  preference, project, project-state, task, decision, knowledge and experience,
  including retired, conflicting, `desktop-private`, `wechat-private` and `qq-private`
  records;
- `tests/fixtures/recall-eval/queries.jsonl` — 82 annotated Chinese questions:
  15 exact fact, 18 paraphrase, 9 single-character noise, 14 multi-memory relation,
  11 temporal, 8 conflict/abstention, 7 scope isolation.

Each question carries `requiredIds` (must find), `acceptableIds` (also relevant),
`forbiddenIds` (must not appear), `answerable`, `temporalIntent` and the read scope
to run under.

### Result on this fixture (2026-12-23)

| Metric | legacy | hybrid | Δ |
|---|---:|---:|---:|
| Recall@1 | 0.756 | 0.756 | 0 |
| Recall@3 | 0.860 | 0.866 | +0.006 |
| Recall@5 | 0.890 | 0.915 | **+0.025** |
| MRR | 0.877 | 0.877 | 0 |
| nDCG@5 | 0.600 | 0.609 | +0.009 |
| Precision@5 | 0.821 | 0.839 | +0.018 |
| Single-character noise hits | 0 | 0 | 0 |
| Stale injection | 0 | 0 | 0 |
| Scope leakage | 0 | 0 | 0 |
| Forbidden hits | 0 | 0 | 0 |
| Tokens mean | 266.3 | 278.3 | +12.0 |

Latency at this scale is dominated by machine noise: repeated runs move the p95
between roughly 0.3 and 0.7 ms in both strategies. The budget that matters — 600
tokens, 8 items — is unchanged; the mean rises only because the graph channel puts
*more relevant* memories into the same budget.

The category that the graph channel is supposed to fix — `multi_memory_relation` —
moves **Recall@5 0.786 → 0.929 (+18% relative)**, and nothing else regresses.

### Release gates

From the design document, all satisfied on the fixture above; `npm run eval:recall:gate`
enforces the hard subset in CI:

1. scope leakage = 0 ✔
2. retired/inactive injected = 0 ✔
3. MRR not below the baseline ✔
4. hybrid Recall@5 ≥ 0.90, MRR ≥ 0.85, Precision@5 ≥ 0.80 ✔
5. Precision@5 not down by more than 1pp ✔ (up)
6. single-character noise = 0; noise-query hit rate ≤ 0.35 ✔
7. graph p95 ≤ 1.5× lexical ✔ (sub-millisecond noise dominates)
8. token budget unchanged ✔ (still a hard 600 cap)
9. no network, no embedding, no LLM call in default retrieval ✔
10. `legacy` reproduces 0.4.1 ✔

## 6. Known limits

- **One hop only.** Multi-hop chains are not followed. The evaluation does not
  currently show a need; if it does, PPR is the next step, not before.
- **Two-character coincidences.** The relevance floor rejects a *single* CJK
  character. Two Chinese characters that happen to coincide (`技术`, `作用`) are a
  harder semantic problem and are still returned by an explicit search. The
  committed fixture reports that separately (`Noise queries w/ any hit`) rather
  than pretending it is solved.
- **Semantic channel is opt-in.** Retrieval still works with no embedding provider by
  default. When `semanticSearch` is enabled with a loopback `embeddingEndpoint` and
  `embeddingModel`, cosine candidates join the same RRF fusion; failures degrade to
  lexical + graph. No vector scores are fabricated when the endpoint is absent.
- **50 ms is not promised.** Latency above is for 80 memories on the machine that
  ran the evaluation; it is a measurement, not a guarantee.
- **Browser E2E runs against a stand-in shell.** The flows drive a real browser over
  the real `MemoryPage`, the real RPC route and the real vault, but the host shell
  around the page is a stand-in (`scripts/ui-e2e-flows.mjs` needs a sidebar entry and
  a `DSH_HOME`, neither of which exists on a machine without the desktop app). The
  page, the transport and the files on disk are real; the window chrome is not.

## 7. End-to-end verification (0.5.0)

| Run | Result |
|---|---|
| `scripts/ui-e2e-flows.mjs` (real browser, real RPC, real vault) | **86 / 86 checks** |
| Recall Lab flow (`hybrid` vs `legacy` on a linked pair) | **16 / 16 checks** |
| `npm test` (unit + integration, threshold raised so the delete guard does not interfere) | see CHANGELOG |

The Lab flow asserts the four things that can silently drift apart: the graph channel
really reaches a memory lexical search cannot, the relation line names both ends, the
rendered rows are byte-identical to `previewRecall`, and switching to `legacy` removes
exactly the entry the graph added.
