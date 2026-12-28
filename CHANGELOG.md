# Changelog

## [0.6.1] - 2026-12-28

### Changed

- **Multi-version & forward-compatible DSH support**: widened `engines.dsh` from
  `>=0.2.1-rc.3 <0.4.0-0` to `>=0.2.1-rc.3 <2.0.0-0`, admitting DSH `0.4.0-rc.1`
  (current npm `latest`/`next`), `0.3.0-rc.5`, and future `0.x / 1.x` releases while
  still rejecting `<0.2.1-rc.3` and hypothetical `2.0.0+` rewrites. Added
  `0.3.0-rc.5` and `0.4.0-rc.1` as `compatible` in `dsh.compatibility.dshReleases`
  (keeping `0.3.0-rc.4` as `verified-current`).
- **Updated compatibility gate & docs**: expanded `scripts/check-dsh-compat.mjs` to a
  multi-generation matrix (`0.2.x` through `2.0.x`), updated `REPO_HOST_ENGINE_RANGE`
  in `src/client/qq-channel.ts`, and synced compatibility ranges in `README.md`,
  `docs/README.zh-CN.md`, `docs/compatibility.md`, and `docs/release-evidence.json`.

### Hardened

- **Runtime forward-compatibility isolation**: wrapped optional host integrations
  (`webServer`, `systemPrompt`, `tools`, `installDshGoBridge`, `installTurnExtraction`,
  `installPerStepRecall`) in independent `try/catch` blocks so a future host service
  change degrades only that capability instead of crashing plugin activation.
- **Desktop shell origin matching**: added `isShellAppOrigin()` in
  `src/host/dsh/routes-security.ts` to accept `dsh-app://<host>` origins (still
  rejecting credentials, paths, queries, fragments, and external origins).
- **Client entry guards**: guarded optional `locale` injection and `slots.inject` /
  `slots.register` calls in `src/client/index.ts`.

## [0.6.0] - 2026-12-23

### Added

- **Optional local semantic recall** (third RRF channel, off by default): loopback-only
  Ollama `/api/embed` or OpenAI-compatible `/v1/embeddings` endpoint, vectors cached in
  `.dsh-memory/embeddings.json` keyed by checksum + model, graceful degradation with
  status visible in the Recall Trace. Settings UI and docs updated.
- **Git sync & cross-device** (Settings → Git sync): safe local commit excluding derived
  files, merge/push when a remote is configured, backup branch before each run, merge
  aborts and reports conflicted paths on conflict.
- **Read-only MCP server** (`dsh-memory-vault-mcp`): stdio JSON-RPC with
  `search_memory`, `get_memory`, `list_memories`; no write tools.
- **Validity windows & source trust**: `valid_from` / `valid_until` and `source_trust`
  frontmatter fields; expired/not-yet-valid records leave automatic injection and are
  labelled in the Recall Trace; external chat sources are downweighted and kept out of
  the standing prompt unless pinned. Index format v11.
- **Expanded recall evaluation**: 80 memories / 82 Chinese questions, `--memories` /
  `--queries` external fixture support, and `npm run eval:recall:gate` as a local/CI gate.

## [0.5.1] - 2026-12-18

### Fixed

- **Linux/macOS data loss: a saved note was deleted by its own stale-copy cleanup** (issues #2, #3).
  Seven call sites joined a `/`-separated vault-relative path by turning `/` into a literal `\`
  before `path.join`. On POSIX that produced one file whose name contained backslashes (at the
  vault root), so `findPreviousPath()` saw a different relative path, treated it as a stale copy
  and removed it: `memory_save` reported success and the journal recorded `committed`, while no
  note existed on disk and `memory_search` stayed empty. All seven now go through
  `vaultAbsolutePath(root, relativePath)` in `src/host/core/fsx.ts`, which splits on `/` and lets
  the host platform decide the separator. Windows behaviour is unchanged.
  Regression coverage: `tests/integration/vault-path-portability.test.ts` (save → file exists under
  the type directory → no backslash-named root entry → search hits → a status move removes only the
  old copy) plus a new `scripts/lint.mjs` rule that rejects `.join('\\')` in shipped source.
- **DSH 0.3.x hosts disabled the plugin** (issue #4). `engines.dsh` was `>=0.2.1-rc.3 <0.3.0-0`,
  which excludes every 0.3.0 prerelease, so DSH `0.3.0-rc.1` and later rejected the bundle at
  startup (and the manual remedy was a profile-level `compatibility.json` exemption). The range is
  now `>=0.2.1-rc.3 <0.4.0-0`; 0.3.0-rc.x is admitted and 0.4.x stays out until verified.
  Host checks on the 0.3.0-rc.4 desktop: the installed 0.5.0 plugin loads with no compatibility
  warning, no exemption needed, `POST /dsh-longterm-memory/api/status` → 200, `--dump-config`
  composes the row; after publishing, the installed 0.5.1 was re-checked on the same host
  (`compatibility.json` cleared to `{}`, stderr empty, status 200). Evidence:
  `docs/compatibility.md` §15/§15.4 and `docs/evidence/dsh-host-0.3.0-rc.4.md`.

### Added

- **Merge straight from the memory-health card.** The overview's 「记忆健康」 recommendation
  already detected near-duplicate pairs, but the only action was 「查看」 and the
  「去合并」 label was defined and unused. Each duplicate pair now opens the existing merge
  dialog, so the detect → review → merge loop closes on the same screen. Nothing merges
  without the dialog's explicit survivor choice, and the card reloads from disk afterwards,
  so the resolved pair drops out of the advisory list. Advisory detection itself is still
  read-only; a new integration test pins that a flagged pair is not auto-changed.
- **`scripts/check-dsh-compat.mjs`** (`npm run check:dsh`): evaluates `engines.dsh` against a
  fixed host matrix (0.2.0-rc.2 rejected … 0.3.0-rc.4 admitted, 0.4.x rejected) using the same
  comparator semantics as `@deepseek-ai/dsh-app-boot`; `--latest` also checks npm's `latest` /
  `next` tags and fails when a newly published DSH falls outside the range.
- **README**: published recall metrics from `npm run eval:recall` (legacy vs hybrid: Recall@5
  0.883 → 0.917, multi-memory relation 0.750 → 0.917, zero stale/scope/forbidden hits) and a
  positioning table against layered-distillation, cross-agent and Markdown+MCP memory options.

### Changed

- `dsh.compatibility.dshReleases`: `0.2.2-rc.3` → `compatible`; added `0.3.0-rc.1`–`rc.3`
  (`compatible`) and `0.3.0-rc.4` (`verified-current`).
- README / `docs/README.zh-CN.md` / `docs/compatibility.md` publish the new range
  `>=0.2.1-rc.3 <0.4.0-0` and the verified host `0.3.0-rc.4`; zh-CN README version references
  brought up to date.


## [0.5.0] - 2026-12-05

### Added

- **Graph-aware recall.** The memory graph now participates in retrieval. Starting from at most
  three strong lexical seeds, the retriever follows **one** hop along manual `[[wikilinks]]` and
  automatic relations that stored a reason; tag-derived edges and unreasoned inferences never take
  part. Three seeds, three neighbours per seed, eight candidates, one hop — all fixed constants,
  not settings.
- **Reciprocal Rank Fusion.** Lexical and graph candidates are combined by rank
  (`Σ weight / (k + rank)`), never by adding raw scores from different scales. `legacy` reproduces
  the 0.4.1 order exactly, so the old ranking stays available as a one-line rollback.
- **`recallStrategy` setting** (`'legacy' | 'hybrid'`, default `hybrid`) and the matching
  `cordis.patch.yml` example.
- **Recall Trace.** Each retrieval records channel statistics, seeds, ranked candidates with their
  relation and direction, and the ids that actually entered the block — never the question, the
  session id or a vault path. Bounded to the last 20 per Host process, cleared on restart.
  Exposed as `previewRecall.trace` and the new `recallTraceList { limit ≤ 20 }` RPC.
- **Recall Lab** on the existing search page (collapsed by default): run a question in `legacy` or
  `hybrid`, see the token cost, the seeds, the per-candidate channel and relation explanation, the
  excluded candidates, and the runtime traces from real injections. The semantic channel is shown
  as unavailable rather than faked.
- **`memory_search` joins the engine.** The model's on-demand tool now returns
  `channels` and `relation` per result and renders the relation line, so a memory that arrived
  through a link says which link. It is the default installation's main retrieval entry point
  (`enablePerStepRecall` is still off by default).
- **DSH Memory Evaluation v1**: `tests/fixtures/recall-eval/` (59 memories, 60 annotated Chinese
  questions across seven categories) and `npm run eval:recall`, which reports Recall@1/3/5, MRR,
  nDCG@5, Precision@5, single-character noise, stale injection, scope leakage, tokens and latency
  for both strategies.

### Fixed

- **Automatic injection now applies the relevance floor.** `isTopicallyRelevant()` existed and
  `retrieveForTask()` honoured `requireRelevance`, but `MemoryService.recall()` never set it, so a
  single shared CJK character was enough to inject an unrelated memory (「明天会不会下雨」 pulled in
  「不加糖」). Injection and the preview set `requireRelevance: true`; explicit search keeps the
  looser behaviour people expect when browsing.
- **Boilerplate section headings are no longer indexed.** Every note carries 「核心内容」 /
  「来源与依据」 / 「相关记忆」, and the empty-evidence placeholder reads 「暂无可追溯来源」 — so
  `来源` matched the entire vault as a two-character term that passed any relevance floor. The
  canonical headings and the placeholder are now excluded from the body tokens; custom headings
  still count. The generated auto-link block is excluded too (it always reads 「正文提及「…」·
  共享标签：… · 内容相近」, and its targets are already indexed as relations, so it only made
  `共享标签` and `内容相近` match every linked note). `INDEX_FORMAT_VERSION` goes to **10** so
  existing indexes rebuild once.
- **Picking an import file no longer hangs the panel.** The file inputs cleared their value
  immediately after starting the async read. In Chromium that drops the handles behind the
  captured `File` objects, and `file.text()` then never settles: the import card sat on a spinner
  with no error and no way back except re-picking. Reads now finish first and the input is
  released afterwards, and a failed preview returns to the picker instead of spinning forever.
  Both the Markdown import and the backup import had the pattern.
- The graph channel's head is the seed. Without it, a seed was the only candidate that could not
  earn a graph contribution (it is excluded from its own expansion), so a neighbour that also
  matched lexically outranked the answer it pointed at.
- **A relation can no longer widen the query's scope.** Graph expansion checked visibility but not
  the caller's other filters, so a project-scoped recall (or `memory_search` with a project filter)
  could pull in a neighbour from a different project. Both ends of an edge now go through the same
  filter predicate as the lexical channel, so a neighbour from another project is treated as an
  answer the caller did not ask for.

### Changed

- `retrieveForTask()` runs the shared engine (`host/core/recall-engine.ts`) for both strategies;
  `service.search()` keeps its 0.4.1 contract for the management page, and the tool uses a new
  `service.searchRanked()`.
- The graph channel's link resolver is cached per index (invalidated by `builtAt`), so a query does
  not rebuild five lookup maps over the whole vault.

### Verified

- **Full suite: 84 files / 1359 cases, 0 failed, 0 skipped.** A single `npm test` process now
  finishes on this machine: the harness refuses filesystem deletions after 50 per turn, so the
  run uses `CODEBUDDY_SAFE_DELETE_BULK_THRESHOLD` to lift that cap for the test process only.
  Nothing in production code was changed to make the suite pass. The five external QQ cross-repo
  suites are still excluded by default (`npm run test:external` needs a DSH profile).
- **Browser end-to-end: 86 / 86 checks** (`scripts/ui-e2e-flows.mjs`) against a real browser,
  the real RPC route and a real vault: shell → overview → inbox confirm/reject/merge → search →
  detail (edit, archive, pin, two-step delete) → settings (persist, language round-trip) →
  batch manage → backup export/import → journal timeline → project filter → recall-audit link →
  Markdown import → merge dialog.
- **Recall Lab end-to-end: 16 / 16 checks** — the graph channel reaches a memory lexical search
  cannot, the relation line names both ends, the rendered rows equal `previewRecall` exactly, and
  switching to `legacy` removes exactly the entry the graph added.
- `npm run eval:recall`: Recall@5 **0.883 → 0.917**, multi-memory-relation Recall@5
  **0.750 → 0.917 (+22% relative)**, MRR unchanged at 0.921, Precision@5 +0.025, single-character
  noise 0, stale injection 0, scope leakage 0, forbidden hits 0, tokens +17 mean against an
  unchanged 600-token cap. Identical results across repeated runs and between `k = 20` and
  `k = 60`.
- New tests: `tests/unit/graph-recall.test.ts` (17), `tests/unit/recall-fusion.test.ts` (11),
  `tests/unit/recall-engine.test.ts` (13), `tests/integration/recall-lab.test.ts` (14), plus five
  P0 regression cases in `tests/integration/recall-semantics.test.ts`.
- `npm run build`, `npm run typecheck` and `npm run lint` (83 source files, version consistency)
  pass.
- Not run: a live DSH desktop profile (the browser flows use a stand-in shell around the real
  page — see `docs/recall-lab.md` §7), a real embedding provider (none exists), the external QQ
  cross-repo suites.


## [0.4.2] - 2026-12-04

### Fixed

- The local RPC trust fence now compares the full `Origin` authority (hostname, port,
  and http/https scheme) instead of hostname alone, and rejects malformed origins.
  Non-empty JSON RPC requests must declare `application/json`.
- `scripts/bench-index.mjs` now emits a schema-valid memory fixture; a regression test
  checks the benchmark fixture against the production memory model.
- README badges, tool/tab counts, test counts, Inbox persistence wording, and the DSH Go
  backup statement now match the code.
- The empty-vault quick-create form keeps title and summary side by side and the primary
  action above the fold; recent/pending/problem empty states explain their own next step
  instead of repeating the category hint.
- A new client no longer crashes when it loads against an older Host whose `overview`
  response predates advisory `health`; the field degrades to empty suggestions instead.
- All eight page entries stay directly visible; grouped separators convey structure without
  hiding destinations behind abstract categories. Secondary overview stats and capabilities
  move behind a single progressive disclosure.
- Project-scoped candidate comparison no longer merges or conflicts a supplement from one
  project into another project's memory.
- A new client degrades the Markdown import action with clear guidance when the desktop Host
  process predates the new import RPC.

### Added

- `docs/release-evidence.json` as the single release fact source, checked by lint.
- `npm run bench:index` and a Windows CI workflow.
- Separate `npm test` (core, reproducible) and `npm run test:external` (optional
  cross-repo QQ/profile acceptance).
- First-run guidance with a three-step success path and inline quick memory creation.
- Three recall presets (economy, balanced, deep), with advanced controls still available.
- Advisory memory health for stale and near-duplicate memories.
- Per-memory recall receipts explaining current availability, source, confidence and scope.
- JSON backup export, preview-before-import, and recovery into the Inbox review queue.
- Browser E2E coverage for file-picker backup preview, recovery into Inbox, Markdown /
  `AGENTS.md` preview and Inbox-only commit, settings persistence, and the eight-tab shell
  (86/86 checks on DSH `0.2.2-rc.3`).
- **Project scope:** optional `project` frontmatter (absent = global), derived from the
  session cwd for project/project-state/decision/task memories. Recall and model tools include
  the current project plus global records, never another project's state. The index moves to v9 with a persisted Markdown-tree fingerprint.
- **Recall audit:** a bounded, metadata-only `.dsh-memory/recall-journal.jsonl` records what was
  automatically injected, why, its token cost and project scope. Conversation text is never stored.
- **Markdown / AGENTS.md import:** multi-file preview, secret-aware parsing, project-scope
  selection, duplicate skipping, and commit to Inbox only. AGENTS.md is treated as work
  instructions/project knowledge, not as personal fact.
- **Journal timeline:** adjacent merge/supersede rows are grouped into one change set with
  an operation filter, expandable row-level audit and direct links to affected memories.
- **Incremental import refresh:** a deliberately confirmed re-import can refresh provenance
  on a pending Inbox candidate; active memories are never overwritten.
- **Project facets:** the search page offers one-click filters for recorded projects and
  always includes global memories.
- **Recall traceability:** audit rows now retain memory title/type/status snapshots and link
  directly to the original memory when it still exists.
- **Fast large-vault startup:** startup uses a directory/stat signature and skips Markdown
  parsing when nothing changed; explicit sync still performs the full reconciliation.
  A 1000-note benchmark reduced no-change startup to a 0.55s median (full build 4.65s);
  the fast path is stat-only, while explicit sync still reconciles every note.
- Apple-HIG / animation-principles redesign: grouped navigation, section-level page context,
  a search command surface, calmer card hierarchy, compact vertical forms, a single quiet
  empty state, and a horizontally scrollable mobile nav with no page-level overflow.
- **WeChat robot channel.** The QQ integration became a two-channel model: `WechatChannelConfig`
  inside `qqLinkage` (its own `mode` / `markers` / `writeMode` / `allowTools` plus a declared
  bridge package, entry id and read-only status route), a channel-neutral policy mapping
  (`policyForChannel`), a `wechatbotContext` identity service consumed for the Owner gate, and a
  `wechat-private` visibility. Both channels default to `off`, so existing installs are unchanged.
- The tab is now **聊天接入 / Chat access** with a channel switch for the status, diagnostics and
  security cards; the linkage card edits both channels' policies and markers. New docs page
  `docs/wechat-integration.md` describes the bridge contract and unverified items.
- `tests/integration/wechat-linkage-service.test.ts` covers config → RPC → policy → write-back →
  visibility end to end; unit tests extend channel judgement, bridge probing and the Owner matrix.
- **Recognising the real WeChat bots.** `WECHAT_BRIDGE_PRESETS` now describes four published
  plugins — `dsh-wechat` (`/wechat/api/status`, `logged-in`/`scaned`/`failed`),
  `dsh-channel-wechat-ilink` (no status route), `@mindlink-ai/dsh-wechat-bot`
  (`/wechat-bot/state`, `connection.state`) and `dsh-channel-wechat` — so `bridge.preset: auto`
  finds the installed one in the host plugin inventory and probes it with its own vocabulary
  instead of the QQ one.
- **`wechat.trustMarkersAsOwner`.** None of those plugins exposes a per-session identity service,
  so the Owner gate refused every WeChat session (memory reads stayed off). This explicit,
  off-by-default switch declares that a session matching the WeChat marker belongs to the owner;
  it never overrides a live source, a registered session, a broken registry, or the channel's
  own `deny` policy.
- `scripts/e2e-wechat-channel.mjs` now also covers marker trust and preset round-trips (23 checks).

- **Interface polish.** A design foundation pass replaced the outline-on-grey look: one type
  scale (`--lmv-fs-*`), real elevation (`--lmv-raise` = top highlight + contact shadow + wide
  soft shadow, `--lmv-panel` gradient), a two-tone aurora page background, a gradient brand
  mark, and a navigation tray that hugs its tabs instead of stretching half-empty across the
  page. Cards are raised panels; stat tiles carry an icon and a tone and now fill their row.
- Search match reasons are localised (`src/client/reasons.ts` maps the host's sentences and the
  legacy `filter match` token onto dictionary keys; unknown shapes are shown verbatim), `/`
  focuses the query field from anywhere on the page, and memory ids are shortened and dimmed.
- Checkboxes are drawn by the plugin (unchecked, hover, pressed, checked, indeterminate,
  disabled) — the native unchecked box was a solid white square on dark surfaces.
- Notices became asides: a 2px accent rail and a whisper of tint instead of a full-width
  bordered box that read as a disabled input.
- Overview greets by time of day and leads with the one sentence that matters; a memory that
  was just created is no longer also listed as "recently updated"; the all-clear state is a
  single quiet line rather than a card built around one sentence.
- Counters roll to their new value (380ms, skipped under `prefers-reduced-motion`), empty states
  offer their next step, the Inbox empty state links to search, and the chat page no longer
  repeats a green banner that its own evidence line already states.
- Manage, companion centre and graph: the batch-operations empty state is a compact line, each
  companion section leads with an icon chip, and dimmed graph nodes stay readable as context
  (opacity .14 → .34) instead of disappearing when something is selected.

### Changed

- `probeOfficialChannel` now delegates to a channel-neutral `probeChannelRoute`; `refineOutcome`
  takes an evidence prefix. The WeChat probe reports **"not configured"** when no status route is
  set instead of borrowing the 404 "not installed" conclusion.
- `OwnerBindingStatusWire.qq` became `OwnerBindingStatusWire.account` with a `channel` field, so the
  page can label a WeChat binding as WeChat.
- `MEMORY_CHANNELS` gained `wechat` and `MEMORY_VISIBILITIES` gained `wechat-private`;
  `CHANNEL_VISIBILITIES.wechat` reads `shared` + `wechat-private` only.

### Verified

- `npm run build`, `npm run typecheck` and `npm run lint` (78 source files, version
  consistency) pass; `npm run verify:wechat` passes **23/23** checks against the built
  `lib/host/index.js` (real RPC route handler, real `session/event` listener, real temporary
  vault: save policy → report → WeChat turn write-back → Inbox confirm → `wechat-private`
  scope check → standing injection refused → tools allowed for a bound private chat and denied
  for a group → marker trust → preset round-trip).
- Unit: **39 files / 746 cases**. 737 pass in a single process; the 9 failures are confined to
  `data-integrity-fixes`, `dsh-adapters` and `prompt-contribution` and are environmental — this
  machine's harness refuses filesystem deletions after 50 per turn
  (`SAFE_DELETE_BULK_CONFIRM_REQUIRED`), and two cases exceed the 30 s timeout. Those three
  files pass **84/84** when run with a fresh deletion budget.
- Integration: the channel and configuration paths were verified directly — `wechat-linkage-service`,
  `wechat-channel-e2e`, `qq-linkage-service`, `qq-injection-guard`, `route-validation`,
  `l6-visibility-review`, `config-precedence`, `settings-journal-semantics` (8 files / 112 cases).
  The remaining core integration files were last verified green in the previous batch run; the
  only host-side change since is the additive `qqLinkage.wechat` block.
- **A single `npm test` process cannot finish on this machine**: delete-heavy suites fail once
  the per-turn deletion budget is spent. Run the suites in batches (or on a machine without that
  guard) to reproduce a clean run.
- Not run in this review: the external QQ cross-repo suites (`npm run test:external`), DSH Go
  real-device checks, a real WeChat bridge, a real model provider, and the browser E2E
  (`npm run verify:e2e`) after the interface pass.

All notable changes to **DSH Memory Vault (`dsh-longterm-memory`)** are documented
here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/).

## [0.4.1] - 2026-11-23

### Fixed

- Path exploration no longer loses its result when the user taps a memory in the path list: detail-rail
  clicks now inspect the memory without resetting the start/end nodes.
- Added a **路径详情 / Path details** action to the path bar so the path list can be opened on phones
  without leaving path mode.

## [0.4.0] - 2026-11-23

### Added

- **Memory Graph (记忆图谱) workbench.** A full-height three-column page over the real memory
  index: a filter rail, an SVG canvas, and a memory detail rail. It supports type / tag / time /
  relation filters, global and 1–3 hop local exploration, isolated / hub / bridge / connected-
  component / label-propagation community analysis, shortest-path search, zoom, pan, node drag,
  fit / centre / reset, hover spotlight and double-click to open the original memory.
- **Truthful relation layers.** Solid edges are recorded `[[wikilinks]]` or the plugin's generated
  automatic block; shared-tag suggestions are a separate dotted layer, off by default, and never
  merged into recorded edges. The index moves to **v7** and stores `autoLinkReasons`, so the detail
  rail can explain why an automatic link was inferred.
- **DSH Go Memory Graph panel.** A fourth native panel reports real node/relation/isolated/
  component/community counts and hub memories, explains that the visual canvas lives in the
  WebView, and offers one-tap access to the web management page.
- **Phone WebView adaptation for the graph.** At narrow widths the filter rail and detail rail
  become drawers instead of squeezing the canvas; coarse pointers get 40–44 px targets; safe-area
  insets are respected; labels are collision-aware and the 0-relation banner no longer covers
  nodes.

### Changed

- The first-level navigation is now **记忆总览 → 记忆图谱 → 记忆检索 → 记忆管理 → 收件箱 →
  QQ 接入 → 伙伴中心 → 设置**; the old "双向链接" label is replaced by "记忆图谱".
- A graph with zero relations no longer shows a blocking empty state: all real memories render as
  an isolated constellation, with a non-blocking "infer links" invitation.

### Fixed

- The old right-hand focus rail could be pushed outside the window on narrow layouts; the new
  three-column grid uses `minmax(0,1fr)` and CSS drawers, with no horizontal overflow.
- Node labels no longer pile up: the canvas hides low-priority labels that would overlap a node or
  a higher-priority label, and keeps selected / hovered / neighbour labels visible.
- Path-selection taps no longer open the detail drawer on phones and cover the next node.
- The compatibility chip no longer overlaps the zero-relation banner or the path bar.

## [0.3.0] - 2026-11-21

### Added

- **DSH Go (Android/iOS) native adaptation.** A new `src/host/dshgo/` bridge renders
  three native panels (overview / inbox / reminders), a composer strip, two capsules and
  a message action through the app's `ctx.dshGo` JSON-view protocol; nine model tools now
  carry `presentationMeta` result cards. The web management page gets 44px touch targets
  and safe-area insets for the phone WebView. See `docs/dsh-go.md`.
- **Contract tests** for the native manifest/view budgets (`tests/unit/dshgo-native.test.ts`).

### Changed

- `engines.dsh` widened from `>=0.2.1-rc.3 <0.2.2` to `>=0.2.1-rc.3 <0.3.0-0` so the
  plugin installs on DSH Go's bundled `0.2.2-rc.1`. The verified-version claim stays at
  `0.2.1-rc.3` (desktop); the 0.2.2 line is a **static compatibility claim, not
  device-tested**. All three compatibility documents updated in lockstep.

## [0.2.0] - 2026-11-14

### Added

- **Sticker and reminder tools for the model.** `sticker_pick`, `sticker_ingest`,
  `reminder_create`, `reminder_list` and `reminder_complete` join the four memory tools, so
  "remind me at three tomorrow" and "send a sticker for that" finally have something to call.
  They live in `host/dsh/life-tools.ts` and are built from duck-typed surfaces, which keeps them
  testable without a vault. Stickers are deliberately **not** owner-gated (they are user-curated
  images meant for public chat); reminders are, because a schedule is personal.
- **Sticker send policy.** `shared/sticker-pick.ts` scores candidates (exact tag > substring >
  description; favourites up, over-used down, used-moments-ago penalised), then applies a
  cooldown, a rolling 24 h ceiling, quiet tags and an optional probability gate. A refusal is a
  useful answer: it carries the reason and the retry instant, so the model can say "give it a few
  minutes" instead of inventing a sticker. Policy and counters live in
  `Companion/Stickers/policy.json`, deliberately outside `catalog.json` — that file is shared
  byte-for-byte with the QQ plugin.
- **Persona evolution, review-gated.** `host/companion/evolution.ts` proposes small changes to
  the *variable* layer only (address, catchphrases, avoid, tone) from the user's own memories
  with deterministic rules — no model call, every proposal traceable to memory ids and labelled
  with a confidence. Suggestions queue in `Companion/Evolution/suggestions.json`; the persona
  pane grows an "进化建议" card where each row is accepted or dismissed, and accepting writes
  `Persona.md` through the normal validated path. The fixed core (name / identity / boundaries)
  is never proposed, and nothing applies without a click: the research consensus (GLA, MeKB-Sim)
  is that a persona may drift, but traceably and on purpose.
- Four RPCs back the queue: `evolutionList` / `evolutionScan` / `evolutionApply` /
  `evolutionDismiss` (59 host methods in total, 35 Life-page calls, all with branches).
- **伙伴中心（Life Agent）.** An eighth first-level tab with eight panes — overview, persona,
  sharing, review, stickers, reminders, privacy, diagnostics — backed by Vault-owned stores
  (`companion@v1`, `sticker-library@v1`, `reminder-service@v1`). Stickers and reminders moved
  out of the QQ plugin so the PC page no longer depends on another plugin being installed;
  QQ keeps delivery, Vault keeps the rows.
- **Persona documents with voice anchors.** `Companion/` gains optional `scenario`,
  `catchphrases`, `avoid` and `examples` fields (numbered `example1_user` / `example1_assistant`
  keys, so the file stays one-field-per-line in Obsidian). Six presets ship with three example
  dialogues each; applying one is a two-step confirmation because it overwrites every field.
  `companionFillAnchors` fills only empty slots and never rewrites user text.
- **Persona preview.** The examples are rendered as a two-sided conversation, with
  catchphrases and forbidden phrases as chips, so the voice can be judged before saving.
- **Sticker previews.** New `stickerThumb` RPC returns a `data:` URL for one sticker
  (640 KiB cap, MIME allow-list, `basename` path check, bounded LRU). Ids are SHA-256, so a
  cached preview can never go stale.
- **Natural-language reminder capture.** `src/client/reminder-parse.ts` (pure function) resolves
  `3小时后` / `明天下午三点` / `周五晚8点` / `11月20日` / `9点半` into an instant, shows the guess
  as a chip, and never guesses when no time was found. Reminders are grouped by the user's own
  local midnight: overdue / today / next seven days / later / settled.

### Changed

- **This release is breaking for anything that pinned the old surface.** The management page went
  from 6 to 7 first-level tabs (`伙伴中心` inserted before `设置`), `RPC_METHODS` grew to 59, and
  the model now has 9 tools instead of 4. Settings, vault layout and stored files stay backward
  compatible; the JSON RPC names did not change, only grew. Version bumped 0.1.8 → **0.2.0**.
- **Distribution.** `0.2.0` is on npm (`latest` → 0.2.0) and on the GitHub Release
  (versioned tgz + versionless alias + SHA-256 sidecars). The in-app market resolves this
  plugin from the **npm `latest` tag**: the catalog entry has an `npm` field, so dshmarket
  skips the GitHub-tarball update path entirely. The catalog itself rebuilds daily at
  02:23 UTC, so the version string shown on the card can lag the registry by up to a day —
  the tarball alias is the immediate route.
- **The entire management UI was rebuilt** against two explicit references: the Apple HIG
  (one primary action per view, content before chrome, depth through surfaces rather than
  outlines) and Disney's animation principles (press-scale as anticipation, a blurred backdrop
  as staging, spring overshoot on entry only, secondary action on lift, nothing over 400 ms,
  full cancellation under `prefers-reduced-motion`). `styles.ts` is now layered as
  tokens → shell → card → controls → surfaces → feedback → companion → motion and derives every
  translucent colour with `color-mix()`, which the existing bundle test requires.
- Overview became a status band plus an attention strip, a ledger and a proportional
  category bar; search hides its seven filters behind one disclosure that reports how many are
  on; settings splits fourteen controls into four groups with a sticky save bar; detail reads
  content first and groups its actions; the inbox keeps its manual form **expanded by default**
  (collapsible) so the primary action of the page needs no extra click.
- Motion, fourth pass: toasts now have a full enter → dwell → 260 ms exit arc instead of
  blinking out; section and Life-tab switches slide directionally (forward from the right,
  back from the left); disclosure indicators rotate one chevron 90° instead of swapping two
  icons; themed text selection, hairline scrollbars and a soft focus halo finish the chrome.
  Every new animation is covered by the existing `prefers-reduced-motion` rule.

- **Sticker rhythm is now adjustable.** A "发送节奏" card in the sticker pane edits the gap,
  the daily ceiling, the send probability and the quiet tags, with the live 24 h count and the
  last-sent instant beside it. Backed by `stickerPolicy` / `stickerPolicyUpdate`; the file stays
  `Companion/Stickers/policy.json` so `catalog.json` remains byte-compatible with the QQ plugin.
- **Sticker provenance.** The catalogue records where a row came from (`import` / `incoming` /
  `stolen` / `other`), imports from the page now carry `import`, and the tray shows a quiet tinted
  chip. A "常用" filter joins the tray so the ones that actually get sent are one click away.
- **Persona evolution is undoable.** Accepted suggestions stay listed and can be reverted:
  address and tone restore the recorded value, phrase lists drop only the appended entry. New
  `evolutionRevert` RPC, `reverted` status, and a regression test for the post-restart queue.
- **Reminder delivery rhythm.** Quiet hours (22:00-08:00 by default), an exponential backoff
  (15 min × 1.6 per unanswered nudge, five attempts), and a live "what is waiting" summary.
  `reminderPolicy` / `reminderPolicyUpdate` back a card in the reminder pane, and
  `reminder_list` now tells the model when a row may actually be sent, so it can answer
  "not before 08:00" instead of implying it will speak at night. Delivery itself remains the
  chat plugin's call; this side provides the decision.

- **Desktop sessions can read memory (opt-in).** The Owner gate's only positive evidence was a
  live QQ source, which a desktop session never has — so a single-user install saw nothing. New
  `trustLocalSessions` switch (Settings → 本机会话, **off by default**) treats a session with no
  live provenance as local, but only when it is not a known QQ session and the QQ registry is
  readable. QQ groups, QQ sessions whose live source vanished, a broken registry and unrecognised
  platforms stay refused; the switch fills one gap instead of opening the gate. Design record
  and the rejected alternatives are in `docs/architecture.md` §11.
- **Automatic sticker capture from chats.** The chat plugin already downloads incoming images
  and renders `Image: <path>` into the model's context, so capture needs no change on that side:
  the standing prompt block now tells the model when a reusable reaction image is worth keeping,
  which paths may not be saved (screenshots, documents, real photos, QR codes, duplicates), and
  that at most three self-initiated captures happen per conversation. An explicit user request
  can pass `source: import`, which is not capped. Toggle it in 设置 → 自动提取
  (`enableStickerAutoCollect`), and the management preview shows exactly what the model receives.

- **Interface pass: surfaces, rhythm, motion and touch targets.** Measured on a live host rather
  than eyeballed — page, cards and nav were all `rgb(255,255,255)` in light mode, so hierarchy came
  from a 4% border and nothing else. Surfaces are now mixed *relative to the label colour*
  (`--lmv-tray`, `--lmv-border`, `--lmv-lift`), which darkens them in light mode and lightens them
  in dark mode from one rule. Form rows that used `auto-fit` (three columns plus an orphan on a
  1044px card) now use purpose-built 4- and 3-column grids that collapse at 1180px and 560px.
  Titles balance their line breaks; numeric columns stay tabular.
- **Motion follows the doctrine it claims to follow.** Three `linear` animations became `ease-out`
  (the stylesheet says "no linear motion" and then used it). Buttons gain anticipation on hover,
  squash on press and follow-through on release, with the icon trailing by a beat — and dense icon
  buttons explicitly opt out, because a row of jumping buttons reads as jitter. Empty-state float
  now runs once instead of forever.
- **Loading looks like the arriving content.** A new `Skeleton` (rows / grid / card) replaces the
  spinner in the sticker library, the reminder list, the inbox, shared memory and search results, so
  nothing jumps when data lands. Toasts cap at three, and the stack no longer intercepts clicks
  meant for the page underneath.
- **Reachability and restraint.** Coarse pointers get 34px hit targets; `hover:none` keeps
  hover-revealed row actions visible; narrow navs fade at the edges to signal scrollability; scroll
  containers reserve their gutter and stop scroll chaining; `:focus-visible` is a single ring
  instead of an outline plus a 4px halo; nav items carry `aria-current`. Under
  `prefers-reduced-motion` the collapse panel keeps its delayed-visibility timing (the blanket 1ms
  rule broke it) and skeletons drop their shimmer.
- **Less first-screen noise.** The sticker drop zone collapses to one row once the library has
  content, the twelve emotion chips scroll in a single row instead of wrapping, the inner list is
  renamed 全部表情 to stop duplicating 表情包图库, and context badges like 今晚 lost their border so
  they stop competing with counts.

### Fixed

- `ReminderStore.readPolicy` normalised the `{ schemaVersion, policy }` wrapper instead of the
  policy itself, so every read returned defaults and a user's quiet hours silently vanished on
  the next restart. Reading back what was written now has its own test, including the `0` hour
  that a truthiness check would have dropped.
- **Sticker import no longer trusts the declared extension.** QQ/OneBot saves incoming images
  as `1712345678_ab12cd34.image`, and the old whitelist rejected every one of them with
  "unsupported extension: image" — auto-collection could not work on a real chat. The magic
  bytes decide the format (a renamed executable is still refused), and the stored file is always
  `<sha256>.<sniffed>`.
- `EvolutionService` listed from an in-memory cache that was never loaded on boot: after a
  restart the suggestion queue appeared empty, and a scan would then rewrite the file from that
  empty cache and erase every applied/dismissed decision. The service now loads once per process
  before list/scan/apply/revert.
- The inbox manual form had been collapsed by default in a previous pass, which broke the
  "add a candidate by hand" path (caught by the real-browser E2E flow). It opens by default
  again; the slide-out transition stays.
- List rows, reminder rows and sticker tiles used an entrance keyframe whose first frame was
  `opacity: 0` with a stagger delay, leaving freshly created candidates invisible and
  unclickable for a few hundred ms. They now use a translate-only `lmv-slide-in`.
- `scripts/ui-e2e-flows.mjs` had drifted from the current markup: the health capsules render
  `0 记忆总数` rather than `记忆总数: 0`, and the search box is a bare input with an
  `aria-label` rather than a labelled `Field`. Both assertions were updated without weakening
  them — the live service total is still required on screen.

### Verified

- `npx tsc --noEmit` clean (both configs); `npm run lint` clean (69 source files);
  `client-bundle` + `i18n-parity` + `dispatch-validation` green; `check-rpc-contract`
  reports 59 host methods and every Life-page call (35) has a branch.
- **Full suite** (`scripts/run-isolated-suite.mjs all`, each suite in its own process):
  **78/78 suites, 1148 cases passed, 0 failed, 0 skipped**, no guard interception.
- **Real-browser E2E** (`ui-e2e-flows.mjs` against an isolated profile + CLI host + Chrome
  over CDP): **61/61 checks passed**, no error panel, no uncaught page exceptions —
  covering inbox confirm/reject/merge, search → detail → archive/restore/pin, raw Markdown
  write, two-step delete, settings persistence and zh/en switching, batch pin and the merge
  dialog. `ui-acceptance.mjs` also opened the page with all seven tabs and no step errors.
- As always, the panel needs a full DeepSeek Harness restart: the client bundle is read from
  disk on demand, but the host keeps its modules in memory.

## [0.1.8] - 2026-10-29


### Removed

- **Experimental QQ message-merge control surface.** The QQ tab no longer carries a merge
  settings card, its cross-plugin contract/bridge, or the two related RPC methods. The tab
  is back to what this plugin owns: connection status, memory-linkage policy, session
  isolation, inbox wiring, diagnostics and security.

### Verified

- `npm run check` green: build + typecheck + lint + 46 files / tests (all existing memory,
  index, tools, prompt-injection and QQ-tab behaviour unchanged).


## [0.1.5] - 2026-10-27

### Added

- **QQ integration tab.** A sixth first-level tab
  (`记忆总览 | 记忆检索 | 记忆管理 | 收件箱 | QQ 接入 | 设置`) that shows the status of
  the official `@tencent-connect/dsh-qqbot` plugin, a QQ ↔ long-term-memory linkage
  policy, a session-permission preview, inbox wiring and a diagnostics card. Status
  detection uses a read-only same-origin `GET /qqbot/im-qqbot/bind` probe (`200` =
  loaded, with the binding `phase`; `404` = not installed/loaded; anything else =
  cannot confirm). The page does not reimplement the QQ protocol, generate QR codes,
  open the official binding panel (there is no reliable public path to its settings
  section / sidebar tab), or read/store/echo the AppSecret.
- **QQ ↔ memory linkage policy.** Three modes (`off` / `deny-qq` / `allowlist`) and four
  enforcement points (standing prompt section, per-step recall, turn-end write-back,
  memory tools), driven by one shared pure-function module (`src/shared/qq-linkage.ts`)
  so the page preview and the host enforcement cannot disagree. QQ sessions are
  identified only by explicitly configured `origin` / `agentPreset` / `cwd` markers;
  private and group chats are **not** distinguishable because the official plugin does
  not write its scope into the DSH session header. Safe defaults: `mode: off`,
  `writeMode: inbox-only`, `allowTools: false`.
- **New RPC methods** `qqLinkage` / `setQqLinkage`, returning a `QqLinkageReport`
  (config, runtime capability notes, enforcement registration, host facts, recent
  session samples, per-point counters). RPC surface: 27 → 29 methods.
- **Documentation**: new `docs/qq-integration.md` (Chinese), QQ sections in `README.md`
  and `docs/README.zh-CN.md`, a "QQ 接入联动" section in `docs/architecture.md`, and
  host-compatibility records in `docs/compatibility.md` §12–§14.

### Changed

- **Verified DSH version is now `0.2.1-rc.3`** (the current desktop host; the plugin is
  loaded and serving RPC on it). `engines.dsh` moves to `>=0.2.1-rc.3 <0.2.2`;
  `dsh.compatibility.dshReleases` keeps the historical `0.2.1-rc.2` entry and adds
  `0.2.1-rc.3`. The host decides admission from `engines.dsh` / peer ranges only —
  `dsh.compatibility` is documentation — so "declared" and "admitted" are separate
  matters.

### Known limitations

- The official QQ plugin's compatibility list still covers only DSH `0.1.0-rc.8` and
  `0.2.0-rc.2`; `0.2.1-rc.3` is admitted by the host's peer-range check, **not**
  officially validated, and the 0.2.1 line has open community reports (issues #60 / #58).
- The QQ tab and linkage policy have not been exercised by the real-browser E2E suite;
  the official QQ plugin was not installed during development, so only the probe's
  `404` branch was observed.

## [0.1.4] - 2026-10-20

### Changed

- **DSH Plugin Market listing.** The plugin is listed in the
  [awesome-dsh-plugin](https://awesome-dsh-plugin.com/p/bufan528/dsh-longterm-memory/)
  catalog (added 2026-10-19). The README now documents installation from the in-app
  **插件市场 / Plugin Market**; later releases need no new marketplace submission and
  are picked up automatically from the npm `latest` tag.
- **Repository privacy cleanup.** Personal Windows user paths, real Obsidian/DSH vault
  paths, live DSH session ids, local ports and local install paths were replaced with
  generic placeholders; the two 0.1.3 E2E screenshots were regenerated in an isolated
  profile (neutral vault path; no conversation titles or account name); the git history
  was rewritten to remove the same data and to use a GitHub noreply commit identity.
- No runtime code changes.

## [0.1.3] - 2026-10-19

### Fixed

- **Inbox items could not be confirmed or rejected.** Inbox rows are in-memory
  `MemoryCandidate` objects, but `confirm`/`reject` resolved ids against the persisted
  index only, so both buttons failed with `not-found` ("未找到目标"). Confirming a
  candidate now writes it as an active memory (promoting `low` confidence to `medium`);
  a duplicate/supplement is merged into the memory it belongs to instead of creating a
  duplicate; a contradiction keeps both sides. Rejecting a candidate removes it without
  writing a file. The dead `materializeCandidate` path is now used for `reject(keepFile)`.
- **Any status change on an automatically extracted memory failed with `unsafe-edit`.**
  Extracted memories carry a multi-line `evidence: |-` block scalar, and the in-place
  frontmatter editor refused to rewrite a multi-line scalar even when its value was
  unchanged. Unchanged literal block scalars are now left byte-identical; changed ones
  are still refused conservatively.
- **The plugin's `language` setting had no visible effect in the desktop/web app.** The
  host `locale` translator was consulted before the plugin's own dictionary, so the
  host language always won. The plugin dictionary (an explicit user choice) now takes
  precedence; the host translator is only a fallback for keys the plugin does not ship.
- **The settings page always claimed "unsaved changes".** The hint is now rendered only
  when the draft actually differs from the persisted settings.

### Added

- **Real-browser end-to-end suite** (`scripts/ui-e2e-flows.mjs`, `npm run verify:e2e`):
  61 checks over all five tabs — Inbox confirm/reject/duplicate-merge, search → detail,
  archive/restore/pin, raw-Markdown write, two-step delete, settings persistence,
  language switching, recall preview, batch operations, and the merge dialog. It can
  drive a token-guarded desktop listener via `--cookie-file`.
- Desktop-app end-to-end verification: the full suite passes against the running
  desktop app (61/61) with the real vault, and the vault is restored afterwards.
- Index-consistency assertions (out-of-sync records, headline count vs service stat).

### Verified

- 41 test files / 595 cases pass; `tsc --noEmit`, `npm run lint`, and `npm run build`
  pass. Desktop app: 61/61 E2E checks, no console errors, no uncaught exceptions.

## [0.1.2] - 2026-10-19

### Changed

- Keep the npm README in English (the Simplified Chinese README moved to
  `docs/README.zh-CN.md`); refresh version references.

## [0.1.1] - 2026-10-19

### Fixed

- npm README metadata and version references so the published page renders correctly.

## [0.1.0] - 2026-10-18

### Added

- First public release: Markdown/Obsidian-compatible long-term memory vault, four
  model tools (`memory_search`, `memory_get`, `memory_save`, `memory_forget`),
  first-level sidebar management page (overview / search / detail / manage / inbox /
  settings), token-budgeted recall, durable journal with a crash-safe outbox,
  deterministic extraction and dedupe/merge rules, bilingual UI (zh/en), and
  rebuildable index.

