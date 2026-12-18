<p align="center">
  <img src="icon.svg" width="88" height="88" alt="DSH Memory Vault icon" />
</p>

<h1 align="center">DSH Memory Vault · 长期记忆</h1>

<p align="center"><strong>Long-term memory for DeepSeek Harness, stored as a plain Markdown vault you own.</strong></p>

<p align="center">
  A first-level sidebar page, nine model tools, token-budgeted recall, and a durable
  history journal — no database, no telemetry, no cloud. Your memories stay as
  Obsidian-compatible <code>.md</code> files on disk.
</p>

<p align="center">
  <a href="https://github.com/bufan528/dsh-longterm-memory/stargazers"><img src="https://img.shields.io/github/stars/bufan528/dsh-longterm-memory?style=flat-square" alt="GitHub stars" /></a>
  <img src="https://img.shields.io/badge/license-MIT-22c55e?style=flat-square" alt="MIT License" />
  <img src="https://img.shields.io/badge/DSH-%3E%3D0.2.1--rc.3%20%3C0.4.0--0-7C3AED?style=flat-square" alt="DSH 0.2.1-rc.3 to 0.3.x" />
  <img src="https://img.shields.io/badge/node-%3E%3D20-339933?style=flat-square&logo=node.js&logoColor=white" alt="Node >= 20" />
  <img src="https://img.shields.io/badge/status-preview-E5B650?style=flat-square" alt="Preview" />
  <a href="https://dsh.works/awesome-dsh-plugins/"><img src="https://img.shields.io/badge/listed_on-dsh.works-00c2e9?style=flat-square&labelColor=0d0d0d" alt="listed on dsh.works" /></a>
  <a href="https://dshmarket.com/"><img src="https://img.shields.io/badge/in--app_market-dshmarket-4f6ef7?style=flat-square" alt="available in dshmarket (in-app Plugin Market)" /></a>
</p>

<p align="center">
  <a href="#install"><strong>Install</strong></a> ·
  <a href="https://awesome-dsh-plugin.com/p/bufan528/dsh-longterm-memory/"><strong>DSH Plugin Market</strong></a> ·
  <a href="https://dsh.works/awesome-dsh-plugins/"><strong>dsh.works</strong></a> ·
  <a href="#features">Features</a> ·
  <a href="#configuration">Configuration</a> ·
  <a href="#data-safety">Data safety</a> ·
  <a href="#privacy">Privacy</a> ·
  <a href="#development">Development</a> ·
  <a href="docs/README.zh-CN.md"><strong>简体中文</strong></a>
</p>

> **Project status (2026-12-18).** `0.5.1` is a maintenance release: it fixes the POSIX
> data-loss bug reported on Linux/macOS (a vault-relative `/` was turned into a literal `\`, so
> `memory_save` reported success while its own "stale copy" cleanup deleted the note — issues #2
> and #3), widens `engines.dsh` to `<0.4.0-0` so **DSH 0.3.x** is admitted (issue #4; host-level checks
> on the 0.3.0-rc.4 desktop, see [docs/compatibility.md](docs/compatibility.md) §15), and adds
> a lint rule that forbids hard-coded backslash joins plus real-file regression tests.
> `0.5.0` makes the memory graph participate in retrieval (one bounded hop from strong lexical
> seeds), fuses the channels by rank with RRF, explains every result in the
> **召回实验台 / Recall Lab**, and ships a committed Chinese evaluation
> (`npm run eval:recall`) that measures the change instead of asserting it. `0.4.2` added the
> **WeChat robot channel** (a first-class peer of QQ with its own policy, identity and
> `wechat-private` visibility) and an **interface polish pass** (raised panels, one type scale,
> a navigation tray that hugs its tabs, drawn checkboxes, localised search reasons). `0.4.1`
> added the **Memory Graph** workbench (real relations, isolated/hub/bridge analysis, local
> exploration, path search, derived shared-tag edges) and a fourth DSH Go native panel, on top
> of the 0.3.0 DSH Go support and the 0.2.0 feature set. Install with npm `@latest` or the
> version-agnostic `dsh-longterm-memory.tgz` on the
> [latest GitHub Release](https://github.com/bufan528/dsh-longterm-memory/releases/latest).
> See [What's new](#whats-new), [DSH Go](docs/dsh-go.md),
> [WeChat](docs/wechat-integration.md) and [CHANGELOG.md](CHANGELOG.md).
> The plugin is **listed in
> two community registries**:
> the [DSH Plugin Market](https://awesome-dsh-plugin.com/p/bufan528/dsh-longterm-memory/)
> (added 2026-10-19) and the
> [dsh.works community registry](https://dsh.works/awesome-dsh-plugins/)
> (`dshworks/awesome-dsh-plugins`, **verified**, added 2026-10-19). The in-app
> **插件市场 / Plugin Market** is the [dshmarket](https://github.com/dsh-market/dsh-market)
> plugin and reads that same catalog, so the plugin is discoverable and one-click
> installable there as well (no separate submission). Install it from the in-app
> market, or from npm with `dsh plugin add dsh-longterm-memory@latest`. The desktop-app
> plugin entry is verified end-to-end in the running desktop app (**86/86 real-browser checks**
> on DSH 0.2.2-rc.3 across all eight tabs, including backup preview and recovery; the 0.1.5 QQ
> tab was verified separately on an isolated 0.2.1-rc.3 host, see
> [docs/evidence/qq-verification.md](docs/evidence/qq-verification.md)). See [Install](#install),
> [What's new](#whats-new) and [Project status & limitations](#project-status--limitations).

---

## What's new

**0.5.1 — POSIX path fix + DSH 0.3.x compatibility.** Two external bug reports are fixed.
On Linux/macOS, seven call sites turned a vault-relative `/` into a literal `\` before
`path.join`, which created one file whose name contained backslashes; `findPreviousPath()` then
deleted it as a stale copy, so `memory_save` returned success while no note survived (issues #2
and #3 — the macOS report's 「文件已从 `Preferences\…` 移动到 `Preferences/…`」 is exactly this).
All seven now go through one helper, `vaultAbsolutePath()`, which lets the host platform decide
the separator; `scripts/lint.mjs` forbids `.join('\\')` in source, and a new integration suite
(`tests/integration/vault-path-portability.test.ts`) pins save → file on disk → search → status
move on real files. `engines.dsh` is widened from `<0.3.0-0` to `>=0.2.1-rc.3 <0.4.0-0`, so
DSH 0.3.0-rc hosts no longer disable the plugin (issue #4); verified on the 0.3.0-rc.4 desktop
host (loads with no compatibility warning, `POST /dsh-longterm-memory/api/status` → 200,
`--dump-config` composes every row — the desktop run used the installed 0.5.0 and 0.5.1 keeps the load
path unchanged; see [docs/evidence/dsh-host-0.3.0-rc.4.md](docs/evidence/dsh-host-0.3.0-rc.4.md)).
`npm run check:dsh` evaluates the range against a fixed host matrix and, with `--latest`, fails
when a newly published DSH falls outside it.

**0.5.0 — Memory Intelligence.** Retrieval is no longer lexical-only. From at most three strong
lexical seeds the retriever follows **one** hop along manual `[[wikilinks]]` and automatic relations
that stored a reason, then fuses the two channels with Reciprocal Rank Fusion — by rank, never by
adding scores that live on different scales. Access control is unchanged and is checked at *both*
ends of every edge, so a relation can never reach into a scope the caller cannot read. Every
retrieval writes a bounded, process-local **Recall Trace** (channel statistics, seeds, the relation
that brought each memory in, what actually entered the block) and never stores the question. The
**Recall Lab** on the search page runs `legacy` vs `hybrid` side by side and shows that trace; the
`memory_search` tool uses the same engine, so the default install benefits without enabling per-step
injection. On the committed fixture (59 memories, 60 annotated Chinese questions) Recall@5 moves
0.883 → 0.917 and the multi-memory-relation category 0.750 → 0.917 with no MRR, precision, noise or
leakage regression. Two fixes came out of the work: automatic injection now actually applies the
relevance floor, and the generated section headings are no longer indexed (「来源」 used to match
every note). `INDEX_FORMAT_VERSION` is 10, so an existing index rebuilds once on first start.
See [docs/recall-lab.md](docs/recall-lab.md) and [CHANGELOG.md](CHANGELOG.md).

**0.4.2** turns the QQ integration into a two-channel model and polishes the whole interface.
The **聊天接入 / Chat access** tab now carries QQ **and** a WeChat robot: WeChat has its own
policy (`qqLinkage.wechat.mode` / `markers` / `writeMode` / `allowTools`), its own
`wechatbotContext` identity service, and its own `wechat-private` visibility. Four published
WeChat bots are recognised out of the box (`dsh-wechat`, `dsh-channel-wechat-ilink`,
`@mindlink-ai/dsh-wechat-bot`, `dsh-channel-wechat`) with each one's real status route and
status vocabulary, so `bridge.preset: auto` finds the installed one and probes it in its own
terms; an unconfigured or unrecognised bridge reads as **"not configured"**, never as "not
installed". Both channels default to `off`, so an existing install behaves exactly as before.
The interface pass gives cards real elevation, one type scale, a navigation tray that hugs its
tabs, drawn checkboxes, asides instead of boxed notices, localised search reasons, a `/`
shortcut, and counters that roll. See [docs/wechat-integration.md](docs/wechat-integration.md)
and [CHANGELOG.md](CHANGELOG.md).

**0.4.1** adds the **Memory Graph (记忆图谱)** workbench: a three-column SVG canvas over the
real memory index, with type/tag/time/relation filters, global and 1–3 hop local exploration,
isolated/hub/bridge/component/community analysis, shortest-path search, and a detail rail that
shows why each automatic link was inferred. Recorded relations and shared-tag *derived* edges are
visually and structurally separate; derived edges are off by default. The index moves to v7 so
automatic-link reasons survive a restart. DSH Go gains a fourth native **记忆图谱** panel with
real counts, hub memories and a one-tap WebView entry; the WebView workbench uses filter/detail
drawers and 40–44px touch targets on phones. See [CHANGELOG.md](CHANGELOG.md).

**0.2.0** is a breaking release: the management page gains a first-level tab (伙伴中心 / Companion
centre) with eight panes. At 0.4.1 the page has eight top-level tabs — the RPC surface grew from 50 to 59 methods, and
the model gets five action tools alongside the four memory tools. Stickers, reminders and persona documents become
vault-owned files (`Companion/`, `Reminders/`), each with its own delivery rhythm; persona
evolution is queued for review and undoable; and the Owner gate gains an opt-in local-session
switch so a desktop install can read its own memory. Stored files remain compatible — only the
surface grew. See [CHANGELOG.md](CHANGELOG.md) for the full list and the four bugs found by
round-trip verification.

**0.1.8** removes an experimental QQ message-merge control surface from the QQ tab. The tab
is back to what this plugin owns: connection status, memory-linkage policy, session
isolation, inbox wiring, diagnostics and security. No other behaviour changes; existing
memory data, index, tools, prompt injection and all other tabs are untouched.

**0.1.5** adds a sixth tab, **QQ integration**
(`记忆总览 | 记忆检索 | 记忆管理 | 收件箱 | QQ 接入 | 设置`), plus an optional
QQ ↔ long-term-memory linkage policy (three modes, four enforcement points) and a
diagnostics card. It is documented in [docs/qq-integration.md](docs/qq-integration.md).
The 86-check real-browser E2E suite covers the eight page tabs but does not exercise the QQ connector;
the QQ tab was verified on an isolated 0.2.1-rc.3 host (see
[docs/evidence/qq-verification.md](docs/evidence/qq-verification.md)).

**0.1.4** is a documentation release: the plugin is now **listed in the DSH Plugin
Market** (added 2026-10-19) and in the **dsh.works community registry**
(`dshworks/awesome-dsh-plugins`, verified; it powers the **插件 → DSH 社区** market in
the [dsh-armory](https://github.com/2026heshao/dsh-armory) dashboard). Install or
update from the in-app **插件市场 / Plugin Market**, or from npm. No code changes; it
ships all of the 0.1.3 fixes below.

**0.1.3** made the Inbox actionable and fixed three other user-facing bugs:
- **Inbox is actionable.** **确认入库 / Confirm** and **拒绝 / Reject** now work for
  in-memory candidates. Confirming writes an active memory (`low` confidence is raised
  to `medium`), folds a duplicate/supplement into the existing memory instead of
  duplicating it, and keeps both sides of a contradiction. Rejecting writes no file.
- **Status changes on extracted memories work.** A multi-line `evidence:` block
  scalar no longer blocks saves with `unsafe-edit`.
- **The UI language setting works** (it previously lost to the host locale).
- **No more permanent "unsaved changes" hint** on the settings page.
- **New real-browser E2E suite** (`npm run verify:e2e`) covering all five tabs,
  including the Inbox, detail, settings, batch and merge flows.

Full details: [CHANGELOG.md](CHANGELOG.md) ·
[latest release](https://github.com/bufan528/dsh-longterm-memory/releases/latest)

![Inbox confirm/reject fixed](https://raw.githubusercontent.com/bufan528/dsh-longterm-memory/main/docs/evidence/05-e2e-inbox-confirmed.png)
![Merge dialog](https://raw.githubusercontent.com/bufan528/dsh-longterm-memory/main/docs/evidence/06-e2e-merge-dialog.png)

## Why DSH Memory Vault?

Most "agent memory" features are a vector store or a black-box service. DSH Memory
Vault makes the opposite trade-off:

- **Markdown is the only source of truth.** Each memory is a human-readable note with
  YAML frontmatter. Read, edit, link and back it up in Obsidian or any text editor.
  There is no proprietary format and no export step.
- **The index is disposable.** `.dsh-memory/index.json` is derived data; delete it and
  the plugin rebuilds it from Markdown. Losing the index never loses a memory.
- **Recall is budgeted and transparent.** Injection is computed per assembly from the
  current index with explicit token/item caps; the page shows exactly what the model
  would receive.
- **History is durable.** Every change is recorded in a journal with before/after
  digests, reasons and timestamps. A write-ahead outbox keeps history safe across
  crashes — including the verified window where the Markdown is committed but the
  journal append has not happened yet.
- **Local by default.** No network requests, no model calls, no telemetry; the only
  traffic is the local RPC between the management page and the DSH host.

### Where it fits among memory options

Positioning, not an audited feature matrix. Competitor summaries come from their
dshmarket/README descriptions as of 2026-12; check the source before citing.

| | DSH Memory Vault | Layered-distillation plugins (e.g. dsh-prime-memory) | Cross-agent memory (e.g. dsh-mnemon, memsearch) | Markdown + MCP memory (Basic Memory) |
|---|---|---|---|---|
| Primary form | DSH native plugin (tools + sidebar page + QQ/WeChat + DSH Go panels) | DSH plugin, L0–L3 pipeline, auto recall before each step | DSH plugin (plus other coding agents for the cross-agent ones) | MCP server for any MCP client |
| Storage you can read and diff | Plain Markdown + YAML frontmatter, Obsidian-compatible | SQLite-based layers / derived stores | Local stores or shared Markdown | Markdown + SQLite index, Obsidian-compatible |
| Write governance | Append-only journal with before/after digests, write-ahead outbox, human-review Inbox, conflicts kept side-by-side, credential refusal | Auto-capture and distillation | Auto-capture | MCP tools writing notes |
| Why this result | Recall Trace + Recall Lab (`legacy` vs `hybrid` side by side) | Not documented | Not documented | Not documented |
| License | MIT | per plugin | per plugin | AGPL-3.0 |

If you want **automatic memory with the least ceremony**, a layered auto-extraction plugin is
the right tool. If you want a memory store that stays **auditable, editable and yours** — where
every write has a journal entry, low-confidence or conflicting facts wait for a human, and the
model's recall can be replayed and measured — this plugin is for you.

### Measured recall (`npm run eval:recall`)

Committed synthetic fixture: 59 memories, 60 annotated Chinese questions across seven
categories; same pipeline as runtime, RRF k = 20, budget 600 tokens / 8 items. Full report:
[docs/recall-lab.md](docs/recall-lab.md).

| Metric | legacy (0.4.1 order) | hybrid (default) | Delta |
|---|---|---|---|
| Recall@1 / @3 / @5 | 0.808 / 0.850 / 0.883 | 0.808 / 0.867 / **0.917** | 0 / +0.017 / +0.034 |
| MRR / nDCG@5 / Precision@5 | 0.921 / 0.626 / 0.800 | 0.921 / 0.638 / 0.825 | 0 / +0.012 / +0.025 |
| Multi-memory relation Recall@5 | 0.750 | **0.917** | +0.167 |
| Stale injection · scope leakage · forbidden hits | 0 · 0 · 0 | 0 · 0 · 0 | no regression |
| Mean tokens / mean latency | 212.7 / 0.18 ms | 230.1 / 0.28 ms | +17.4 tokens / +0.09 ms |

## Features

| | |
|---|---|
| **First-level sidebar page** | Registers a `sidebar.panellist` entry and a full management page (**overview / search / manage / inbox / chat integration / companion centre / settings**) — not a chat tab. |
| **Nine model tools** | Memory: `memory_search`, `memory_get`, `memory_save`, `memory_forget` (save refuses credential-like content). Life: `sticker_pick`, `sticker_ingest`, `reminder_create`, `reminder_list`, `reminder_complete`. |
| **Automatic extraction** | Rule-based, fully local candidate extraction at the real `turn/end` boundary. Optional model-assisted extraction is **off by default**. |
| **Ranked recall** | BM25-style lexical ranking over Markdown, with type/status/tag filters and a token budget. |
| **Memory lifecycle** | `pending → active → stale / superseded / archived / conflict`, plus `low/medium/high` confidence. Low confidence and sensitive content wait in the Inbox for human confirmation. |
| **Safe updates** | Deterministic dedupe/merge rules: duplicates merge, additions update while keeping sources, contradictions keep both sides, low confidence goes to Inbox. |
| **Conflict handling** | Conflicting facts are kept side by side, never silently overwritten; a conflict-resolution page supports keep / merge / both. |
| **Crash-safe writes** | Single-file atomic replace, per-file lock, optimistic checksum concurrency, durable journal outbox with idempotent recovery. |
| **Obsidian compatible** | The vault carries `.obsidian/`, `[[wikilinks]]`, stable frontmatter and a human-readable `Index/`. |
| **Companion centre (since 0.2.0)** | A first-level tab with eight panes: overview, persona, shared memory, inbox, stickers, reminders, privacy, diagnostics. Persona voice anchors, a sticker library with previews and a send rhythm, reminder capture in natural language, and persona evolution that stays review-gated and undoable. |
| **Delivery rhythms, not hope** | Stickers obey a cooldown, a 24 h ceiling, quiet tags and an optional probability gate; reminders obey quiet hours (22:00-08:00) and exponential backoff (15 min × 1.6, five attempts). Both live in the vault, and a refusal always carries the reason and the retry instant. |
| **Auto-collect from chat** | Reaction images from a chat are saved to the library on the model's own initiative — at most three a day, never screenshots, documents or real photos. Toggle it under Settings → extraction. |
| **Bilingual UI** | Chinese and English (`language: zh | en`). |
| **Optional chat integration tab (QQ + WeChat)** | Status / detection / linkage policy / diagnostics for the official `@tencent-connect/dsh-qqbot` — read-only where it can be, never reimplements the QQ protocol, never touches credentials. |
| **No runtime dependency on `@deepseek-ai/*`** | The host half only uses the Cordis context passed in, so DSH internals can change without breaking the bundle. |

### Interface

Real acceptance screenshots (headless Chrome, real host data — no mocks):

| Sidebar entry | Management page |
|---|---|
| ![Sidebar entry](docs/evidence/02-sidebar.png) | ![Memory page](docs/evidence/03-page.png) |

More: [overview](docs/evidence/04-1-overview.png) · [search](docs/evidence/04-2-search.png) · [manage](docs/evidence/04-3-manage.png) · [inbox](docs/evidence/04-4-inbox.png) · [settings](docs/evidence/04-5-settings.png) · [dark theme](docs/evidence/theme-dark.png)

## How it works

```mermaid
flowchart LR
  A[DSH host] -->|tools / prompt section| P[Memory Vault host plugin]
  U[Sidebar page] -->|local HTTP RPC| P
  P --> V[(Markdown vault<br/>source of truth)]
  P --> I[(index.json<br/>derived)]
  P --> J[(journal outbox<br/>history)]
  P --> Q[(quarantine<br/>unreadable notes)]
  V -. rebuild .-> I
  J -. recover .-> V
```

- The **host** owns the vault, index, journal and extraction; it never calls a model
  unless you explicitly enable model-assisted extraction with your own provider.
- The **management page** reads and writes through a loopback-only RPC surface
  (`POST /dsh-longterm-memory/api/<method>`, 29 methods) guarded by a browser-trust
  fence (loopback / trusted hosts, `Origin`, `sec-fetch-site`).
- **Recall**: `memory_search` and automatic injection share one engine; explicit
  recall may include retired memories (labelled history), injection only uses current
  facts. `POST /api/previewStanding` and `POST /api/previewRecall` return the exact
  text that would be injected.

## Install

### Option A — from the in-app market (dshmarket, recommended for desktop)

> **How market updates actually work.** The catalog entry has an `npm` field, so dshmarket
> resolves this plugin from the **npm `latest` tag** — not from the GitHub Release tarball URL
> that is also listed. The catalog itself carries a version string and is rebuilt daily
> (02:23 UTC), so after a new npm publish the card may need until the next build to show the
> new version. If the card still shows 0.3.0, use [Option C](#option-c--download-the-latest-packaged-tarball-no-build-required)
> to install the newest build immediately.

In the official desktop app, open **插件市场 / Plugin Market**, search for
**长期记忆** or **DSH Memory Vault**, then install or update from the plugin card and
restart the app when prompted. That in-app market is the
[dshmarket](https://github.com/dsh-market/dsh-market) plugin
([dshmarket.com](https://dshmarket.com/)); it reads the same
[awesome-dsh-plugin](https://awesome-dsh-plugin.com/p/bufan528/dsh-longterm-memory/)
catalog (added 2026-10-19), so **no separate dshmarket submission or association is
needed**. After the first listing, each `npm publish` makes the new version available for
one-click updates once the catalog rebuilds.

Market page: <https://awesome-dsh-plugin.com/p/bufan528/dsh-longterm-memory/>

> **Also discoverable via dsh-armory.** The [dsh-armory](https://github.com/2026heshao/dsh-armory)
> dashboard's **插件 → DSH 社区** market reads the
> [dshworks/awesome-dsh-plugins](https://github.com/dshworks/awesome-dsh-plugins) registry
> (browse at [dsh.works](https://dsh.works/awesome-dsh-plugins/)), where this plugin is
> listed as **verified** with npm `dsh-longterm-memory`. There is no separate submission
> to dsh-armory: keeping the npm `latest` tag current keeps both listings current.

### Option B — install the latest from npm

```bash
dsh plugin --profile web add dsh-longterm-memory@latest
```

> Use `@latest` (or omit the version) so an installation always fetches the newest
> published version. The newest **GitHub** release points at the same build; both are
> listed on the [releases page](https://github.com/bufan528/dsh-longterm-memory/releases).

### Option C — download the latest packaged tarball (no build required)

Every GitHub Release ships a **versionless alias** (`dsh-longterm-memory.tgz`) next to
the versioned copy and their SHA-256 checksums, so "latest" needs no version number:

```powershell
# Stable URL — always the newest release
Invoke-WebRequest -Uri https://github.com/bufan528/dsh-longterm-memory/releases/latest/download/dsh-longterm-memory.tgz -OutFile .\dsh-longterm-memory.tgz

# optional: verify the checksum against the published .sha256 asset
Invoke-WebRequest -Uri https://github.com/bufan528/dsh-longterm-memory/releases/latest/download/dsh-longterm-memory.tgz.sha256 -OutFile .\dsh-longterm-memory.tgz.sha256
(Get-FileHash .\dsh-longterm-memory.tgz -Algorithm SHA256).Hash.ToLower() -eq ((Get-Content .\dsh-longterm-memory.tgz.sha256) -split '\s+')[0]

dsh plugin --profile web add .\dsh-longterm-memory.tgz
```

With the `gh` CLI, the same alias can be fetched version-agnostically:

```powershell
gh release download --repo bufan528/dsh-longterm-memory --pattern "dsh-longterm-memory.tgz" --dir .
dsh plugin --profile web add .\dsh-longterm-memory.tgz
```

No `gh`? Open
<https://github.com/bufan528/dsh-longterm-memory/releases/latest> and download the
asset manually.

### Option D — build this repository and install the tarball (verified)

Requires Node.js ≥ 20 and a DSH CLI. **Use an isolated `DSH_HOME`** so the test
profile cannot touch your daily DSH profile:

```bash
# 1. Build and pack
npm install
npm run build
npm pack                     # -> dsh-longterm-memory-0.5.0.tgz

# 2. Install into an isolated profile
$env:DSH_HOME = "<temporary dir>"                # PowerShell
# export DSH_HOME="<temporary dir>"              # bash
dsh plugin --profile lmv add .\dsh-longterm-memory-0.5.0.tgz

# 3. Start
dsh --profile lmv --no-open --port 0
```

Open the Web UI, click **长期记忆 / Long-term Memory** in the sidebar, and choose a
vault directory (or let the plugin initialize one). You can also pre-set it:

```yaml
# <DSH_HOME>/profiles/lmv/cordis.patch.yml
- id: longterm-memory
  name: dsh-longterm-memory
  config:
    vaultPath: 'D:/path/to/DSH Memory'
    language: zh
```

> **Data-location warning.** If `vaultPath` is unset, the plugin initializes the
> default location (`~/Documents/DSH Memory` on Windows). `DSH_HOME` isolates the
> profile, **not** the vault. Always set `vaultPath` when testing.

## Quick start

1. Install as above and open the page.
2. Click **初始化 / Initialize** and pick a folder (an existing Obsidian vault works).
3. Create a memory with **新建 / New**, or let automatic extraction collect candidates
   at the end of a turn; low-confidence items appear in **收件箱 / Inbox**.
4. Ask the model something related; the plugin injects the standing section and the
   tools return ranked hits from the vault.
5. Open **设置 / Settings** to tune budgets, per-step recall, extraction and language.

## Vault layout

```
DSH Memory/
├── README.md                  # generated; user edits are preserved
├── Memory Home.md             # entry page
├── .obsidian/                 # makes Obsidian treat it as a vault
├── Profile/  Preferences/     # profile, long-term preferences
├── Projects/  Projects/State/ # projects and project state
├── Decisions/  Knowledge/     # decisions, knowledge
├── Experiences/  Tasks/       # lessons, tasks
├── Inbox/                     # candidates awaiting confirmation
├── Archive/  Conflicts/       # retired / contradictory memories
├── Index/                     # human-readable index (regenerated)
├── History/                   # change-history notes
├── Companion/                 # persona documents (since 0.2.0)
│   ├── Persona.md             # name, address, tone, catchphrases, avoid
│   ├── Examples/              # voice anchors, one file per preset
│   ├── Stickers/              # catalog.json, policy.json, image files
│   └── Evolution/             # suggestions.json (review queue)
├── Reminders/                 # one note per reminder, plus policy.json
└── .dsh-memory/               # config.json, index.json, journal/, quarantine/
```

Memory types: `profile`, `preference`, `project`, `project-state`, `decision`,
`knowledge`, `experience`, `task`.
Project, project-state, decision and task memories carry an optional `project`
scope derived from the session working directory. Recall in one project includes that
project plus global memories, never another project's state. Status: `active`, `pending`, `stale`,
`superseded`, `conflict`, `archived`. Format details:
[docs/storage-format.md](docs/storage-format.md).

## Configuration

All settings are optional; defaults live in `src/host/config.ts` and can be overridden
from your profile's `cordis.patch.yml`.

| Key | Default | Meaning |
|---|---|---|
| `vaultPath` | auto-discover / initialize | Absolute memory vault path |
| `language` | `zh` | UI language (`zh` / `en`) |
| `enableTools` | `true` | Expose the nine model tools (four memory, five life tools) |
| `enablePromptSection` | `true` | Inject the standing memory section |
| `standingBudgetTokens` | `700` | Token cap for the standing section |
| `standingMaxItems` | `12` | Item cap for the standing section |
| `recallBudgetTokens` | `600` | Token cap for one recall answer |
| `recallMaxItems` | `8` | Item cap for one recall answer |
| `enablePerStepRecall` | `false` | Splice retrieved memory into each step (replayed for the rest of the session) |
| `enableAutoExtraction` | `true` | Rule-based extraction at turn end (local) |
| `enableLlmExtraction` | `false` | Optional model-assisted extraction (sends turn text to **your** provider) |
| `redactSecrets` | `true` | Refuse credential-like candidates |
| `sensitiveNeedsConfirmation` | `true` | Health/finance/identity content waits for confirmation |
| `maxCandidatesPerTurn` | `5` | Extraction cap per turn |

## Chat integration: QQ + WeChat (optional)

The fifth tab is **聊天接入 / Chat access** (renamed from「QQ 接入」in 0.4.2, because it now
carries two channels); the full tab order is
`记忆总览 | 记忆检索 | 记忆管理 | 收件箱 | 聊天接入 | 伙伴中心 | 设置`
(overview · search · manage · inbox · chat access · companion centre · settings). It is a **status,
navigation, policy and diagnostics** page: it never reimplements a chat protocol and
never copies a connector's code. A switch at the top selects the QQ or WeChat channel for
the status / diagnostics / security cards; the linkage card shows both channels' policies side
by side.

### What the page does

- **Detects the official plugin** with a same-origin `GET /qqbot/im-qqbot/bind` probe
  (4 s timeout): `200` = loaded (the JSON `phase` is `bound`, `waiting`, `starting`,
  `saving` or `failed`), `404` = not installed / not loaded, anything else =
  **cannot confirm**. It does **not** use `ctx.get('im-qqbot')`: the official plugin
  registers no cordis service, so that lookup is `undefined` even when it is loaded.
- **Does not open the official binding panel for you**: the host has a generic
  main-page navigation API, but the official binding UI lives in a settings section /
  right-sidebar tab with no reliable public open path, so the page gives instructions
  for the in-app **设置 → QQ 机器人** section or the right-sidebar **QQ 机器人绑定**
  tab instead.
- **Never generates a QR code and never displays the AppSecret** (the only identity
  value it shows is the non-secret `appId` the official plugin's own status route
  returns).

### QQ ↔ memory linkage

Optional policy enforced at four points; **off by default**:

| Mode | Effect |
|---|---|
| `off` (default) | Identical to running without QQ integration |
| `deny-qq` | Sessions matching your QQ markers do not read long-term memory |
| `allowlist` | Only sessions matching your trusted markers read memory |

The four enforcement points are the standing prompt section, per-step recall,
turn-end write-back (QQ candidates go to the Inbox unless `writeMode: direct`) and the
four memory tools (`allowTools`, default `false`). QQ sessions can only be identified
by markers **you** declare — `origin`, `agentPreset` or `cwd` (for example the
`preset`/`cwd` set in the official plugin's config). **Private and group chats cannot
be told apart**: the official plugin knows the scope internally but does not write it
into the DSH session header, so this plugin does not fake per-group isolation.
Details: [docs/qq-integration.md](docs/qq-integration.md) §5.

### WeChat robot (since 0.4.2)

There is **no official DSH WeChat plugin**, so this plugin does not pretend one exists. The
WeChat channel is a first-class peer of QQ in the same policy engine, with the bridge declared
by you:

- **Built-in recognition.** Four real plugins are recognised out of the box —
  `dsh-wechat` (`/wechat/api/status`), `dsh-channel-wechat-ilink`, `@mindlink-ai/dsh-wechat-bot`
  (`/wechat-bot/state`) and `dsh-channel-wechat` — each with its own status route **and its own
  status vocabulary** (`logged-in` / `online` / …). `bridge.preset: auto` (default) picks the
  installed one from the host plugin inventory; manual mode accepts any other bridge. An
  unrecognised or unconfigured route reads as **"not configured"**, never as "not installed".
- **The identity gap.** None of those plugins exposes a per-session identity service, so by
  default the Owner gate refuses WeChat sessions (fail-closed: chat works, memory reads do not).
  Set `wechat.trustMarkersAsOwner: true` to declare "a session matching my WeChat marker is
  mine", or wait for the bridge to provide `wechatbotContext`.
- **Own policy.** `qqLinkage.wechat.mode` (`off` / `deny` / `allowlist`), `markers`,
  `writeMode` and `allowTools` — independent from the QQ channel. Both default to `off`.
- **Own identity.** A bound WeChat private chat is allowed by the Owner gate; WeChat groups are
  denied. Unbinding QQ cannot affect WeChat.
- **Own visibility.** WeChat-originated memories are `wechat-private`: the desktop **and QQ**
  cannot read them until a human widens the scope. Candidates still park in the Inbox first.

Details and the exact bridge contract: [docs/wechat-integration.md](docs/wechat-integration.md).

### Credentials and vault/profile modes

- The official plugin **writes `appId`/`appSecret` as plaintext YAML into
  `<profile>/cordis.patch.yml`** (no keychain, no encryption). This plugin never reads
  that file, never stores a credential, and never displays `appSecret` (the only
  identity value it shows is the non-secret `appId` from the official status route).
- **Same profile:** QQ sessions and desktop sessions share one Vault — and therefore
  one memory. That is exactly why `deny-qq` / `allowlist` exist.
- **Separate profile:** install this plugin in the QQ profile too and point both
  `vaultPath` values at the same Vault; concurrent writes rely on the existing
  journal / atomic-write / lock machinery. **This plugin never edits any profile.**
- **Mismatched config:** different vault paths mean two independent vaults — not
  shared. Details: [docs/qq-integration.md](docs/qq-integration.md) §7.

### Compatibility caveat

The official `@tencent-connect/dsh-qqbot` lists **only DSH `0.1.0-rc.8` and
`0.2.0-rc.2`** as validated; it does **not** validate DSH `0.2.1-rc.3`. The host still
admits it because the package has no `engines.dsh` and its `@deepseek-ai/dsh-*` peer
floor is evaluated with `includePrerelease: true` — *installable is not validated*.
There are open community reports on the 0.2.1 line (issues #60 / #58). See
[docs/compatibility.md](docs/compatibility.md) §13.

### Installing the official plugin (optional)

```bash
npx @deepseek-ai/dsh plugin --profile <profile> add @tencent-connect/dsh-qqbot
```

Then bind it from the in-app **设置 → QQ 机器人** panel or the right-sidebar
**QQ 机器人绑定** tab (0.5.1+ ships the in-app UI; older versions only print a
terminal QR code). The official plugin is a separate project; this plugin only reads
its binding status.

## Companion centre (since 0.2.0)

A first-level tab, not a chat tab. Eight panes share one set of vault-owned stores, so the page
works without the QQ plugin being installed at all:

| Pane | What it is for |
|---|---|
| 总览 Overview | Four numbers: memories, pending review, conflicts, link state. |
| 人格中心 Persona | `Persona.md` plus voice anchors. Six presets, a two-sided preview, and an evolution queue where every suggestion names the memories it came from. |
| 共享记忆 Shared | Per-memory visibility between desktop and QQ. |
| 记忆收件箱 Inbox | Candidate memories waiting for a decision. |
| 表情图库 Stickers | Import, preview, tag, favourite, and the send rhythm. |
| 提醒中心 Reminders | Natural-language capture (`明天下午三点`), grouping by local midnight, and the delivery rhythm. |
| 隐私安全 Privacy | Owner binding, and the local-session trust switch described below. |
| 运行诊断 Diagnostics | Which execution points the host actually gave us, rather than a green tick that means nothing. |

**Two rhythms, both in the vault.** Stickers: a minimum gap, a 24 h ceiling, quiet tags, optional
probability. Reminders: quiet hours and an exponential backoff. A refusal is information — the
model gets the reason and the instant it may try again, so it says "give it a few minutes"
instead of pretending.

**Persona evolution is review-gated.** Proposals are deterministic (no model call), touch only
the variable layer (address, catchphrases, avoid, tone), never the fixed core (name, identity,
boundaries), and stay undoable after acceptance.

### The desktop session gate

Personal memory sits behind an Owner gate that is fail-closed by default. A QQ C2C session is
allowed by its bound owner; a desktop session has **no** QQ provenance, so it reads nothing —
which is correct for a shared machine and useless for a single-user install.

`trustLocalSessions` (Settings → 本机会话, off by default) resolves that: when enabled, a session
with no live provenance, not known to the QQ registry, and with a readable registry is treated as
local. QQ groups, QQ sessions whose live source vanished, a broken registry, and unrecognised
platforms are still refused — the switch fills exactly one gap, it does not open the gate.

## Data safety

- **Atomic single-file writes** (temp file + rename) and a **per-file lock** with
  stale-lock detection; the lock is released on failure, never leaked.
- **Optimistic concurrency**: edits carry the expected checksum; a stale edit is
  rejected with a reload hint instead of overwriting someone else's change.
- **Index is rebuildable**: `rebuildIndex` / `syncIndex` recover from a deleted or
  corrupt index. Corruption diagnostics are surfaced, not hidden.
- **Durable journal**: every change gets a before/after digest, reason and timestamp.
  A write-ahead outbox recovers when the monthly archive fails, with idempotent
  re-archiving and content-conflict detection (same event id + different payload is an
  explicit integrity error, never a silent merge).
- **Crash-window tests**: commit boundaries are exercised with real child-process
  SIGKILLs, not simulated exceptions — including "Markdown written, commit marker not
  yet persisted" and "recovery itself interrupted".
- **Quarantine**: notes that cannot be parsed safely are isolated, never deleted.

## Privacy

- **No telemetry and no outbound network calls by default.** Host-side acceptance runs
  showed zero network calls; the only client request targets are the local DSH RPC and,
  when the QQ tab is opened, the same-origin read-only `GET /qqbot/im-qqbot/bind` probe
  — both loopback. The 0.1.3 desktop E2E run exercised the real page and asserted zero
  page errors / uncaught exceptions; it is not a packet-level network audit.
- **Model use is opt-in**: automatic extraction is rule-based and local; model-assisted
  extraction (`enableLlmExtraction`) is off and, when enabled, uses the provider you
  configured in DSH.
- **Secrets are refused**: credential-like content (passwords, API keys, tokens,
  private keys) is blocked before it reaches the vault; sensitive categories require
  explicit confirmation.
- **Injection is data, not instructions**: memories are wrapped and labelled as
  untrusted data for the model. See [docs/privacy.md](docs/privacy.md).

## Compatibility

| | |
|---|---|
| DSH runtime | `>=0.2.1-rc.3 <0.4.0-0` (`engines.dsh`; `0.2.0-rc.2` is **not** supported; 0.3.x is supported since 0.5.1) |
| Verified DSH version | `0.3.0-rc.4` — host-level checks: the installed 0.5.0 plugin loads with no compatibility warning and `POST /dsh-longterm-memory/api/status` → 200 (0.5.1 keeps the load path unchanged; see [docs/compatibility.md](docs/compatibility.md) §15); the 86-check browser E2E ran on `0.2.2-rc.3` (§12) |
| Node.js | `>=20` |
| Platform | Windows (primary), Node path rules elsewhere |
| npm package | `dsh-longterm-memory` — published on npm and GitHub; `@latest` is the current build |
| Downloads | [Latest GitHub Release](https://github.com/bufan528/dsh-longterm-memory/releases/latest) — stable alias `dsh-longterm-memory.tgz` (+ `.sha256`), or npm `@latest` |
| DSH Plugin Market | **Listed** in [awesome-dsh-plugin](https://awesome-dsh-plugin.com/p/bufan528/dsh-longterm-memory/) since 2026-10-19; updates follow the npm `latest` tag |
| dshmarket (in-app market) | **Listed** through the same [awesome-dsh-plugin](https://awesome-dsh-plugin.com/p/bufan528/dsh-longterm-memory/) catalog; the catalog is rebuilt daily from the npm `latest` tag (no separate dshmarket submission) |
| dsh.works registry | **Listed + verified** in [dshworks/awesome-dsh-plugins](https://dsh.works/awesome-dsh-plugins/) since 2026-10-19; surfaced by the **插件 → DSH 社区** market in the [dsh-armory](https://github.com/2026heshao/dsh-armory) dashboard |

The `dsh.compatibility` field is informational; `engines.dsh` is the only decision
source. Details and evidence: [docs/compatibility.md](docs/compatibility.md).

**DSH Go (Android/iOS phone client):** supported via the native bridge — 4 native panels
(including the Memory Graph summary), a composer strip, capsules, 9 native tool-result cards,
and a touch-adapted web page. The visual graph opens in the WebView.
See [docs/dsh-go.md](docs/dsh-go.md) for installation, the feature matrix and honest
verification boundaries (the `0.2.2-rc.1` line is a static compatibility claim, not
device-tested).

## Development

```bash
npm install
npm run build        # tsc -> lib/host, esbuild -> lib/client.js
npm run typecheck    # tsc --noEmit
npm run lint         # contract checks + version-consistency check
npm test             # core suite (77 files / 1191 cases, 2026-11-24)
npm run test:external  # optional cross-repo QQ/profile acceptance
npm run check        # build -> typecheck -> lint -> test (clean checkout safe)
npm run bench:index -- --runs 3 --sizes 20,200,1000 --json  # reproducible index baseline
npm run pack:plugin  # build + npm pack
npm run verify:e2e -- --url "http://127.0.0.1:<port>/?token=..."   # real-browser E2E (86 checks)
```

`verify:e2e` drives a real Chrome over CDP, clicks the real management page and checks
every effect through the plugin RPC and the Markdown files on disk. For a token-guarded
desktop listener, mint the desktop launch cookie for the current machine and pass it
with `--cookie-file <name=value file>`.

Tests cover unit, integration, packaging, real HTTP-route validation, and deterministic
fault injection (including real subprocess kills). The browser acceptance scripts are
zero-dependency CDP clients using Node's built-in `WebSocket`.

## Project status & limitations

- **Preview**: API and storage format may still change; `0.1.0` was the first public
  version, and `0.5.0` is the current version in this repository.
- **npm published**: `dsh-longterm-memory@0.5.0` (2026-12-05); the npm `latest` dist-tag
  points at it and registry installation is verified. `0.4.2` (2026-12-04) was the previous
  release. The same build is attached to the latest GitHub Release (`dsh-longterm-memory-0.5.0.tgz`
  plus the version-agnostic `dsh-longterm-memory.tgz` and their `.sha256` files).
- **Listed in the DSH Plugin Market**: the plugin is in the
  [awesome-dsh-plugin](https://awesome-dsh-plugin.com/p/bufan528/dsh-longterm-memory/)
  catalog (added 2026-10-19). Install it from the in-app **插件市场 / Plugin Market**;
  future releases are picked up automatically from the npm `latest` tag, so no new
  marketplace submission is needed per version. The China-region catalog mirror may lag
  the origin by up to about a day.
- **Available in dshmarket (in-app Plugin Market)**: the
  [dshmarket](https://github.com/dsh-market/dsh-market) plugin reads the same
  awesome-dsh-plugin catalog live on every open, so this plugin is already reachable in
  **插件市场 / Plugin Market** — no separate dshmarket submission, claim, or association
  step exists. The live registry on 2026-10-21 showed version `0.1.4` with 5 screenshots;
  updates follow the npm `latest` tag.
- **Also listed in dsh.works**: the entry in
  [dshworks/awesome-dsh-plugins](https://github.com/dshworks/awesome-dsh-plugins) is
  `status: verified` with `npm: dsh-longterm-memory` (added 2026-10-19), so the
  **插件 → DSH 社区** market in the
  [dsh-armory](https://github.com/2026heshao/dsh-armory) dashboard lists and installs it
  without any separate dsh-armory submission. Both registries follow the npm `latest`
  tag; dsh-armory revalidates its catalog cache every few minutes (new installs fetch
  fresh).
- **Desktop verification record**: the current review passed **86/86 real-browser E2E checks**
  against DSH **0.2.2-rc.3**, covering all eight tabs, file-picker backup preview,
  backup-to-Inbox and Markdown/AGENTS.md-to-Inbox recovery, and the 0.4.2 UX changes. The isolated host used a fresh
  profile and temporary vault.
- **QQ integration (0.1.5)**: the QQ tab, the linkage policy and the diagnostics are
  documented in [docs/qq-integration.md](docs/qq-integration.md) and were verified on an
  isolated DSH `0.2.1-rc.3` host with a real browser (see
  [docs/evidence/qq-verification.md](docs/evidence/qq-verification.md)). They are **not**
  part of the 86-check E2E suite yet. The official QQ plugin is not installed on this
  machine, so only its `404` probe branch was observed; the `200` branch and the official
  connector's actual behaviour on DSH `0.2.1-rc.3` are unverified.
- **Known follow-ups**: Inbox candidates are persisted in `.dsh-memory/candidates.json`
  and survive restarts, but are not counted as memory files or placed in `Inbox/` until confirmed.
  JSON backup import and Markdown / `AGENTS.md` import preview both land in Inbox; nothing
  is promoted to active memory without review. A few concurrency
  and move-atomicity edge cases remain open;
  frontmatter and lock regressions found in review were fixed in `0.1.0` and are locked
  by tests.
- **Vault location**: with `vaultPath` unset the plugin initializes
  `~/Documents/DSH Memory`. Set it explicitly to keep test data isolated.

## Documentation

| Doc | Contents |
|---|---|
| [docs/architecture.md](docs/architecture.md) | Architecture, DSH API usage, prompt assembly |
| [docs/storage-format.md](docs/storage-format.md) | Markdown / frontmatter / index / journal formats |
| [docs/privacy.md](docs/privacy.md) | Privacy and threat model |
| [docs/compatibility.md](docs/compatibility.md) | Compatibility contract and evidence |
| [docs/qq-integration.md](docs/qq-integration.md) | QQ integration tab, official-plugin detection, memory linkage, vault/profile modes |
| [docs/verification.md](docs/verification.md) | Verification log and acceptance evidence |
| [CHANGELOG.md](CHANGELOG.md) | Release notes for every published version |
| [docs/troubleshooting.md](docs/troubleshooting.md) | Recovery and FAQ |
| [docs/evidence/](docs/evidence/) | Screenshots and raw acceptance data |

## License

[MIT](LICENSE)





