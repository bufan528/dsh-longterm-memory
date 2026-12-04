/**
 * `MemoryService` — the single coordination point over the vault, index,
 * repository, and engine.
 *
 * Every RPC method and every DSH integration path goes through here, so there is
 * exactly one place that decides when the index is refreshed, when a write is
 * safe, and what a candidate turns into.
 *
 * @module dsh-longterm-memory/host/core/service
 */

import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { appendFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import {
  CONFIDENCE_LEVELS,
  DEFAULT_VISIBILITY,
  MEMORY_STATUSES,
  MEMORY_TYPES,
  TYPE_DESCRIPTORS,
  isProjectScopedType,
  isMemoryChannel,
  isMemoryVisibility,
  type Confidence,
  type JournalChangeSet,
  type JournalEntry,
  type Memory,
  type MemoryCandidate,
  type MemoryStatus,
  type MemoryType,
  type MemoryVisibility,
  type VaultDiscovery,
  type VaultInfo,
} from '../../shared/types.js'
import { newMemoryId, nowIso } from '../../shared/validate.js'
import { buildLinkGraph, type LinkGraphResponse } from '../../shared/links.js'
import { refreshAutoLinks, suggestAutoLinks } from './autolink.js'
import {
  CHANNEL_MODES,
  normalizeQqLinkage,
  QQ_LINKAGE_MODES,
  QQ_WRITE_MODES,
  type QqLinkageConfig,
  type QqLinkagePatch,
} from '../../shared/qq-linkage.js'
import type { QqHostFacts, QqLinkageReport } from '../../shared/protocol.js'
import { QqLinkageRuntime } from '../qq/linkage.js'
import {
  checksum,
  queryIndex,
  type IndexRecord,
  type MemoryIndex,
  type QueryFilters,
  type SearchHit,
  emptyIndex,
} from '../../shared/search.js'
import {
  DEFAULT_SETTINGS,
  ERROR_CODES,
  type CapabilityReport,
  type GetResponse,
  type MergeRequest,
  type BackupExportResponse,
  type BackupImportPreview,
  type BackupImportResult,
  type MarkdownImportCommitRequest,
  type MarkdownImportCommitResult,
  type MarkdownImportRequest,
  type OverviewResponse,
  type RecallAuditEntry,
  type RecallAuditMemory,
  type PluginSettings,
  type RebuildIndexResponse,
  type SaveRequest,
  type SaveResponse,
  type SearchRequest,
  type SearchResponse,
  type StatusResponse,
  type SyncIndexResponse,
  type VisibilityReviewResponse,
  type VisibilityReviewRow,
  type WireHit,
  toWireHit,
} from '../../shared/protocol.js'
import { FsError, pathExists, readTextIfExists, writeFileAtomic } from './fsx.js'
import { checkTargetUsable, discoverVault } from './discover.js'
import { layoutFor, type VaultLayout } from './layout.js'
import { MemoryRepository, scanVault, summarize } from './repository.js'
import {
  buildIndex,
  detectOutOfSync,
  indexLooksFresh,
  journalIndexEvent,
  loadIndex,
  persistIndex,
  syncIndex,
  writeIndexNotes,
} from './indexing.js'
import { collectStats, initializeVault, readVaultConfig, verifyVault, vaultInfo, vaultStatus, writeVaultConfig } from './vault.js'
import {
  candidatesFromModel,
  compareCandidate,
  comparisonTerms,
  extractFromTurn,
  mayAutoApply,
  overlapCoefficient,
  viewsFromIndex,
  type TurnInput,
} from './engine.js'
import { LLM_LIMITS, parseModelAnswer, type LlmAdapter } from './llm-extraction.js'
import { confineDiscoveryToTestRoot } from './discovery-guard.js'
import { parseMemoryDocument, renderMemory } from '../../shared/markdown.js'
import { parseMarkdownImports, type MarkdownImportPreview } from '../../shared/markdown-import.js'
import { CURRENT_PURPOSE, relatedFor, renderHits, standingFacts, tagCounts, retrieveForTask } from './retrieval.js'
import { buildRecallPlan, toRecallTrace, type RecallPlan } from './recall-engine.js'
import type { RecallStrategy } from '../../shared/recall-fusion.js'
import {
  RECALL_TRACE_LIMIT,
  type RecallTrace,
  type RecallTraceMode,
} from '../../shared/recall-trace.js'
import { estimateTokens } from '../../shared/recall.js'

/** Host-side error carrying an RPC error code. */
export class ServiceError extends Error {
  readonly code: string
  readonly detail: string | undefined

  constructor(code: string, message: string, detail?: string) {
    super(message)
    this.name = 'ServiceError'
    this.code = code
    this.detail = detail
  }
}

export interface ServiceDeps {
  /** Where the plugin was told the vault is, before discovery. */
  configuredVaultPath?: string | null
  /** Settings coming from the Cordis row config. */
  configSettings?: Partial<PluginSettings>
  /**
   * Injected discovery, used by tests to control which Obsidian vaults are
   * "present" without reading (or writing) the real machine's configuration.
   */
  discoveryProvider?: () => Promise<VaultDiscovery>
  /**
   * Optional model access for memory extraction. Absent means the feature stays
   * off; it is injected rather than imported so the whole chain is testable
   * without a model call.
   */
  llmAdapter?: LlmAdapter
  /** Reports what the DSH host actually exposed. */
  capabilities?: Partial<CapabilityReport>
  /** Test seam: called at commit boundaries so a child process can be killed there. */
  commitBarrier?: (phase: 'after-stage' | 'after-write' | 'after-survivor' | 'after-other' | 'after-commit') => Promise<void> | void
  /**
   * Absolute path of the loaded host module (`lib/host/index.js`).
   *
   * Used only to derive the **real** DSH profile this process was loaded into:
   * an installed plugin lives at `<DSH_HOME>/profiles/<name>/node_modules/...`,
   * which is a stronger fact than an inherited `DSH_PROFILE` environment
   * variable. Omitted in tests and in self-linked dev installs, in which case the
   * report falls back to the environment and says so.
   */
  modulePath?: string
  logger?: { info: (message: string, ...rest: unknown[]) => void; warn: (message: string, ...rest: unknown[]) => void }
}

export interface TurnProcessingResult {
  candidates: MemoryCandidate[]
  applied: { id: string; action: string }[]
  refused: { reason: string; excerpt: string }[]
  pending: MemoryCandidate[]
  /** True when this exact turn had already been processed (retry / replay). */
  skippedAsDuplicate?: boolean
  /** What the optional model pass did, for the audit trail. */
  modelNote?: string
}

export interface MergePlanStep {
  id: string
  from: string
  to: string
  before: string | null
  after: string
  memory: Memory
}

export interface MergePlanEvent {
  eventId: string
  entry: Record<string, unknown>
}

export interface MergeOperationPlan {
  operationId: string
  at: string
  kind: 'merge'
  survivorId: string
  steps: MergePlanStep[]
  events: MergePlanEvent[]
  result: { id: string; mergedIds: string[] }
}
export class MemoryService {
  private root: string | null = null
  private repository: MemoryRepository | null = null
  private layout: VaultLayout | null = null
  private index: MemoryIndex | null = null
  /** Effective settings (defaults ← config ← user). */
  private settings: PluginSettings
  /** Only the fields the user changed through the management page. */
  private userSettings: Partial<PluginSettings> = {}
  private capabilities: CapabilityReport
  private busy = false
  private discovery: VaultDiscovery | null = null
  private readonly deps: ServiceDeps
  private candidates: MemoryCandidate[] = []
  /**
   * Bounded, process-local recall traces (0.5.0).
   *
   * Never persisted: the whole point is that a restart forgets them. Only the
   * most recent {@link RECALL_TRACE_LIMIT} are kept, and nothing here is ever put
   * into a prompt.
   */
  private readonly recallTraces: RecallTrace[] = []
  private lastIndexError: string | null = null
  /** Turn keys already processed; bounded so a long-lived host cannot grow it. */
  private readonly handledTurns = new Set<string>()
  /** Last model-extraction outcome, surfaced for the audit trail. */
  private lastModelNote: string | undefined
  /** True when this run created the vault (as opposed to adopting an existing one). */
  private vaultCreated = false
  /** The registered system-prompt section descriptor, for honest self-inspection. */
  private standingProbe: { name: string; order: number; text: (context?: unknown) => string } | undefined
  /**
   * QQ 接入联动的运行时。
   *
   * 它与本服务同生命周期，配置从 `this.settings.qqLinkage` 实时读取，因此页面
   * 上保存的策略会立刻在四个执行点生效；计数与样本只存在内存里，从不写盘。
   */
  readonly linkage: QqLinkageRuntime

  constructor(deps: ServiceDeps = {}) {
    this.deps = deps
    this.settings = { ...DEFAULT_SETTINGS }
    if (deps.configuredVaultPath !== undefined && deps.configuredVaultPath !== null) {
      this.settings.vaultPath = deps.configuredVaultPath
    }
    this.linkage = new QqLinkageRuntime({
      config: () => this.settings.qqLinkage,
      ...(deps.logger === undefined ? {} : { logger: deps.logger }),
    })
    this.recomputeSettings()
    this.capabilities = {
      filesystem: true,
      webServer: false,
      systemPrompt: false,
      tools: false,
      sessionEvents: false,
      llmExtraction: false,
      registeredTools: [],
      notes: {},
      ...(deps.capabilities ?? {}),
    }
  }

  /* ------------------------------------------------------------- lifecycle */

  /** Report capabilities back to the caller after the host adapters initialise. */
  setCapabilities(patch: Partial<CapabilityReport>): void {
    this.capabilities = { ...this.capabilities, ...patch, notes: { ...this.capabilities.notes, ...(patch.notes ?? {}) } }
  }

  getCapabilities(): CapabilityReport {
    return this.capabilities
  }

  getSettings(): PluginSettings {
    return { ...this.settings }
  }

  isReady(): boolean {
    return this.root !== null && this.index !== null
  }

  getVaultPath(): string | null {
    return this.root
  }

  /**
   * Resolve the vault and make the index usable.
   *
   * Called on plugin activation and before any read. Three cases, in order:
   *
   * 1. A usable vault already exists → attach it (reuse, never recreate).
   * 2. A path is configured but does not exist → create it there. An explicit
   *    path in `cordis.patch.yml`, or one chosen earlier in the UI, is an
   *    instruction, so no ambiguity is involved.
   * 3. Nothing is configured → use the discovered default, but only on a
   *    **desktop** host. On a server-side host the discovered filesystem is not
   *    known to be the user's own machine, so the plugin asks instead of
   *    creating a vault somewhere the user cannot see.
   *
   * A missing or corrupt index is rebuilt from Markdown here, which is why an
   * index loss is never a data loss.
   */
  async ensureReady(): Promise<boolean> {
    if (this.root !== null && this.index !== null) return true

    // An explicit `vaultPath` is an instruction and must win over discovery. If the
    // discovered location were checked first, a vault that merely *exists* at the
    // default place would silently override the user's configuration — including in
    // tests, where that default can be a real home directory.
    const configured = this.settings.vaultPath
    if (configured !== null && configured !== undefined && configured.trim().length > 0) {
      const discovery = await this.getDiscovery()
      const usable = await checkTargetUsable(configured, { obsidianVaults: discovery.obsidian.vaults })
      if (!usable.ok) {
        this.deps.logger?.warn('dsh-longterm-memory: configured vault path is unusable: %s', usable.reason)
        return false
      }
      await this.initialize(configured)
      return true
    }

    const discovery = await this.getDiscovery()
    if (discovery.current !== null) {
      await this.attach(discovery.current)
      return true
    }

    if (discovery.needsChoice || discovery.candidates.length === 0) return false
    if (discovery.environment !== 'desktop') return false
    const target = discovery.candidates[0]
    if (target === undefined) return false
    await this.initialize(target)
    return true
  }

  private async attach(root: string): Promise<void> {
    this.root = resolve(root)
    this.layout = layoutFor(this.root)
    this.repository = new MemoryRepository(this.root)
    await this.repository.ensureDirectories()
    // Finish archiving history events that were staged before the last shutdown.
    await this.repository.recoverPreparedSaves()
    await this.repository.flushJournal()
    await this.recoverOperations()
    
    await this.loadOrRebuildIndex()
    await this.loadCandidates()
    // Read the user's stored choices before writing anything back, so a fresh
    // activation cannot overwrite them with this run's defaults.
    await this.loadPersistedSettings()
    await this.persistSettings()
  }

  /**
   * Load the persisted index, then reconcile it with Markdown on disk.
   *
   * The index is derived data, and the most natural way a user edits memory is in
   * Obsidian while DSH is closed. Trusting the persisted index alone would make
   * such an edit — including archiving a note by changing `status:` — invisible
   * until someone pressed "sync index", which would leave the model reading stale
   * facts on the very first turn after a restart. One directory walk plus one read
   * per changed file is cheap, so startup reconciles instead.
   *
   * A missing or corrupt index is rebuilt from Markdown here, which is why an
   * index loss is never a data loss.
   */
  private async loadOrRebuildIndex(): Promise<void> {
    const layout = this.layout
    if (layout === null || this.root === null) return
    const loaded = await loadIndex(layout)
    if (loaded.ok && loaded.index.vaultPath === this.root) {
      // An index from another vault path is not trustworthy even if well-formed.
      this.index = loaded.index
      this.lastIndexError = null
      // A full scan is still the source of truth, but it is only needed when the
      // directory/stat signature differs. Unchanged large vaults avoid reading
      // every Markdown note at startup; any edit, add, delete or rename falls
      // through to the existing full reconciliation.
      if (await indexLooksFresh(this.root, this.index)) return
      await this.reconcileIndexWithMarkdown('启动时检测到 Markdown 在插件之外被修改，已增量同步索引')
      return
    }
    if (!loaded.ok) this.lastIndexError = loaded.reason
    await this.rebuildIndexInternal('索引缺失、损坏或与当前仓库不匹配，已从 Markdown 重建')
  }

  /**
   * Bring the in-memory index in line with the files on disk, persisting only when
   * something actually changed.
   */
  private async reconcileIndexWithMarkdown(reason: string): Promise<void> {
    if (this.index === null || this.root === null || this.layout === null) return
    try {
      const result = await syncIndex(this.root, this.index)
      this.index = result.index
      // Persist the fresh tree snapshot even when no memory record changed. A
      // non-memory Markdown edit then costs one startup scan, not one per restart.
      await persistIndex(this.layout, result.index)
      if (result.added.length === 0 && result.updated.length === 0 && result.removed.length === 0) return
      await writeIndexNotes(this.root, result.index)
      await journalIndexEvent(this.layout, {
        at: nowIso(),
        op: 'index-sync',
        id: '*',
        reason,
        after: `新增 ${String(result.added.length)}，更新 ${String(result.updated.length)}，移除 ${String(result.removed.length)}`,
      })
      this.deps.logger?.info(
        'dsh-longterm-memory: startup sync +%d ~%d -%d',
        result.added.length,
        result.updated.length,
        result.removed.length,
      )
    } catch (error) {
      // A failed reconciliation must not block activation; the index stays usable
      // and the next explicit sync or rebuild will fix it.
      this.deps.logger?.warn('dsh-longterm-memory: startup index reconciliation failed: %o', error)
    }
  }

  private async rebuildIndexInternal(reason: string): Promise<RebuildIndexResponse> {
    if (this.root === null || this.layout === null) {
      throw new ServiceError(ERROR_CODES.notInitialized, '仓库尚未初始化，无法重建索引。')
    }
    this.busy = true
    try {
      const built = await buildIndex(this.root)
      this.index = built.index
      await persistIndex(this.layout, built.index)
      await writeIndexNotes(this.root, built.index)
      await journalIndexEvent(this.layout, {
        at: nowIso(),
        op: 'index-rebuild',
        id: '*',
        reason,
        after: `${String(built.index.records.size)} 条记录`,
      })
      this.settings = { ...this.settings, lastIndexRebuild: built.index.builtAt }
      await this.persistSettings()
      this.lastIndexError = null
      return {
        records: built.index.records.size,
        repairedFiles: built.repaired.length,
        quarantined: built.rejected.map((entry) => ({ path: entry.relativePath, reason: entry.reason })),
        duplicates: built.duplicates,
        tookMs: built.tookMs,
      }
    } finally {
      this.busy = false
    }
  }

  /* --------------------------------------------------------------- settings */

  /**
   * Persist only the values the user actually changed.
   *
   * Storing the whole resolved object would freeze today's defaults onto disk,
   * so a later change to the composition's `config` (or to a default) would be
   * silently ignored. Keeping the user's delta separate is what lets
   * `cordis.patch.yml` stay the source of composition defaults.
   */
  /**
   * Persist the stored settings delta.
   *
   * @returns whether the settings reached disk. Callers that changed settings must
   *   surface a `false` as an error: reporting success for a change that was not
   *   persisted would make the UI and the vault disagree after a restart.
   */
  private async persistSettings(candidate: Partial<PluginSettings> = this.userSettings): Promise<boolean> {
    if (this.layout === null) return false
    try {
      await writeVaultConfig(this.layout, { settings: { ...candidate } })
      return true
    } catch (error) {
      this.deps.logger?.warn('could not persist settings: %o', error)
      return false
    }
  }

  /** Read the user's stored delta and recompute the effective settings. */
  async loadPersistedSettings(): Promise<void> {
    if (this.layout === null) {
      this.recomputeSettings()
      return
    }
    const config = await readVaultConfig(this.layout)
    const stored = config === null ? {} : (config.settings as Partial<PluginSettings>)
    this.userSettings = { ...stored }
    this.recomputeSettings()
  }

  /** Effective settings: built-in defaults ← composition config ← the user's choices. */
  private recomputeSettings(): void {
    this.settings = {
      ...DEFAULT_SETTINGS,
      ...(this.deps.configSettings ?? {}),
      ...this.userSettings,
    }
    // 联动配置是嵌套对象：逐字段合并 config 与用户选择，再归一化。直接整体覆盖
    // 会让「只改了 mode」的保存把 config 里的 QQ 标记整段抹掉。
    const configured = normalizeQqLinkage(this.deps.configSettings?.qqLinkage)
    const chosen = this.userSettings.qqLinkage as QqLinkagePatch | undefined
    this.settings.qqLinkage = mergeQqLinkage(configured, chosen)
    if (this.deps.configuredVaultPath !== undefined && this.deps.configuredVaultPath !== null && this.userSettings.vaultPath === undefined) {
      this.settings.vaultPath = this.deps.configuredVaultPath
    }
  }

  async setSettings(patch: Partial<PluginSettings>): Promise<PluginSettings> {
    validateSettingsPatch(patch)
    let vaultSelection: string | null | undefined
    if (patch.vaultPath !== undefined && patch.vaultPath !== this.settings.vaultPath) {
      vaultSelection = patch.vaultPath === null ? null : await this.resolveVaultSelection(patch.vaultPath)
    }
    const rest: Partial<PluginSettings> = { ...patch }
    delete rest.vaultPath

    // Persist the candidate first and commit to the running instance only afterwards.
    // Otherwise a failed write leaves the process on the new values while the error
    // says "本次修改未生效", and the UI would disagree with the vault until restart.
    const candidate: Partial<PluginSettings> = {
      ...this.userSettings,
      ...rest,
      ...(vaultSelection === undefined ? {} : { vaultPath: vaultSelection }),
    }
    const persisted = await this.persistSettings(candidate)
    if (!persisted) {
      throw new ServiceError(ERROR_CODES.internal, '设置未能写入磁盘，本次修改未生效。')
    }
    this.userSettings = candidate
    this.recomputeSettings()
    return this.getSettings()
  }

  /* ------------------------------------------------------- QQ 接入联动 */

  /**
   * 读取聊天通道（QQ / 微信）联动报告：配置、运行时能力、执行点注册情况、宿主事实、
   * 最近会话判定样本与拦截计数。
   *
   * 页面拿到的是**同一份判定**（shared/qq-linkage 的纯函数），所以「页面显示的
   * 策略」与「后端真正执行的策略」不可能不一致。
   */
  qqLinkageReport(): QqLinkageReport {
    return this.linkage.report(hostFacts(this.deps.modulePath), this.root)
  }

  /**
   * 更新聊天通道联动配置（QQ 顶层字段 + `wechat` 通道）。
   *
   * 只接受 {@link QqLinkageConfig} 的字段：枚举值在边界校验，标记列表在归一化
   * 时去空/去重/限长。配置通过既有的 Vault 设置持久化机制写盘，不新建数据库。
   */
  async setQqLinkage(patch: QqLinkagePatch): Promise<QqLinkageReport> {
    validateQqLinkagePatch(patch)
    const merged = mergeQqLinkage(normalizeQqLinkage(this.settings.qqLinkage), patch)
    await this.setSettings({ qqLinkage: merged })
    return this.qqLinkageReport()
  }

  /* -------------------------------------------------------------- discovery */

  async getDiscovery(force = false): Promise<VaultDiscovery> {
    if (this.discovery !== null && !force) return this.discovery
    const discovery =
      this.deps.discoveryProvider !== undefined
        ? await this.deps.discoveryProvider()
        : await discoverVault({ configuredPath: this.settings.vaultPath })
    this.discovery = confineDiscoveryToTestRoot(discovery)
    return this.discovery
  }

  /**
   * Adopt an explicit vault path chosen by the user.
   *
   * A path that already holds foreign data is refused; a path that is already
   * ours is reused without rewriting anything.
   */
  async chooseVault(path: string): Promise<StatusResponse> {
    await this.handleVaultSelection(path)
    this.discovery = null
    await this.attach(resolve(path))
    await this.loadPersistedSettings()
    return this.status()
  }

  /**
   * Validate a requested vault path without changing any runtime state.
   *
   * The switch itself is only committed after the settings write succeeds, so a
   * rejected or unpersistable update cannot leave the instance pointing elsewhere.
   */
  private async resolveVaultSelection(path: string): Promise<string> {
    const target = resolve(path)
    const discovery = await this.getDiscovery()
    const usable = await checkTargetUsable(target, { obsidianVaults: discovery.obsidian.vaults })
    if (!usable.ok) throw new ServiceError(ERROR_CODES.forbidden, usable.reason, target)
    return target
  }

  /** Validate and apply a vault selection immediately (used by explicit chooseVault). */
  private async handleVaultSelection(path: string): Promise<void> {
    const target = await this.resolveVaultSelection(path)
    this.settings = { ...this.settings, vaultPath: target }
  }

  /** Run initialization for the discovered (or supplied) target. */
  async initialize(path?: string): Promise<StatusResponse> {
    const target = path ?? this.settings.vaultPath ?? (await this.getDiscovery()).candidates[0]
    if (target === undefined || target === null || target.length === 0) {
      throw new ServiceError(
        ERROR_CODES.needsChoice,
        '无法自动确定仓库位置，请先选择一个目录。',
        (await this.getDiscovery()).rationale,
      )
    }
    const discovery = await this.getDiscovery()
    const usable = await checkTargetUsable(target, { obsidianVaults: discovery.obsidian.vaults })
    if (!usable.ok) throw new ServiceError(ERROR_CODES.forbidden, usable.reason, target)

    // Record the target as the effective vault path *before* the marker is
    // written: `initializeVault` seeds the marker's `settings` from what it is
    // given, so passing the previous (possibly ignored or stale) path would bake a
    // wrong `vaultPath` into the new vault, which later boots would then treat as
    // the user's own choice and let it override the composition config.
    const resolvedTarget = resolve(target)
    this.settings = { ...this.settings, vaultPath: resolvedTarget }
    this.userSettings = { ...this.userSettings, vaultPath: resolvedTarget }

    const result = await initializeVault(resolvedTarget, {
      settings: { ...this.settings },
      obsidianVaults: discovery.obsidian.vaults,
    })
    if (!result.verification.ok) {
      throw new ServiceError(
        ERROR_CODES.internal,
        `仓库初始化完成但读写校验失败：${result.verification.failures.join('；')}`,
        resolvedTarget,
      )
    }
    this.vaultCreated = result.created
    this.discovery = null
    await this.attach(resolvedTarget)
    await this.loadPersistedSettings()
    await this.repository?.journal({
      at: nowIso(),
      op: 'init',
      id: '*',
      reason: result.created ? '首次初始化长期记忆仓库' : '复用已存在的长期记忆仓库',
      after: target,
    })
    return this.status()
  }

  /**
   * Markdown ⇄ index inconsistencies that have been **discovered and not yet
   * repaired**, keyed by record id.
   *
   * Contract: this is current state, not an event log. Detecting the same file
   * twice keeps one entry; a repair removes exactly the ids it fixed; a failed
   * repair keeps them. `status()` and `overview()` both report this registry, so
   * the page can never disagree with the service.
   */
  private desynced = new Map<string, string>()

  /** Note an inconsistency found by any path (injection check, stat scan). */
  private markDesynced(id: string, reason: string): void {
    this.desynced.set(id, reason)
  }

  /** A record was just confirmed to match its file. */
  private clearDesynced(id: string): void {
    this.desynced.delete(id)
  }

  /**
   * Authoritative stat-only refresh across the whole index: one `stat` per record,
   * no file reads, deduplicated by id. If the scan itself fails, the previous
   * state is kept rather than reported as healthy.
   */
  private async refreshDiagnostics(): Promise<void> {
    if (this.root === null || this.index === null) return
    try {
      const found = await detectOutOfSync(this.root, this.index)
      this.desynced.clear()
      for (const id of found) this.desynced.set(id, 'file-changed')
    } catch (error) {
      this.deps.logger?.warn('dsh-longterm-memory: diagnostics scan failed; keeping previous state: %o', error)
    }
  }

  /**
   * After a repair, drop the ids that are consistent again and keep the rest.
   * One read per still-suspected entry, never a second full scan.
   */
  private async recheckDiagnostics(): Promise<void> {
    if (this.root === null || this.index === null) return
    for (const id of [...this.desynced.keys()]) {
      const record = this.index.records.get(id)
      if (record === undefined) {
        // The repair removed the stale record, so nothing disagrees any more.
        this.desynced.delete(id)
        continue
      }
      try {
        const text = await readTextIfExists(resolve(this.root, record.path))
        if (text !== null && checksum(text) === record.checksum) this.desynced.delete(id)
      } catch (error) {
        this.deps.logger?.warn('dsh-longterm-memory: repair recheck failed for %s: %o', id, error)
      }
    }
  }
  async status(): Promise<StatusResponse> {
    const discovery = await this.getDiscovery()
    const vault = await this.buildVaultInfo()
    return { vault, discovery, capabilities: this.capabilities, settings: this.getSettings() }
  }

  private async buildVaultInfo(): Promise<VaultInfo | null> {
    if (this.root === null || this.layout === null || this.index === null) return null
    const status = await vaultStatus(this.root)
    const stats = await collectStats(
      [...this.index.records.values()].map((record) => ({
        type: record.type,
        status: record.status,
        pinned: record.pinned,
      })),
      // Discovered-but-unrepaired inconsistencies, from the shared registry.
      this.desynced.size,
    )
    return vaultInfo({
      root: this.root,
      reused: status.initialized && !this.vaultCreated,
      initialized: status.initialized,
      obsidianVault: status.obsidianVault,
      stats,
      indexBuiltAt: this.index.builtAt,
      indexCount: this.index.records.size,
      indexHealthy: this.lastIndexError === null,
      indexPath: this.layout.index,
    })
  }

  /* ------------------------------------------------- single-record commit */

  /** Stage one single-record intent with its recovery metadata, before any write. */
  private async stageIntent(entry: JournalEntry, metadata: Record<string, unknown>): Promise<string> {
    if (this.repository === null) throw new ServiceError(ERROR_CODES.internal, '仓库不可用。')
    ;(entry as unknown as Record<string, unknown>)['commitMetadata'] = metadata
    return await this.repository.stageJournal(entry)
  }

  /** Decide what the on-disk state says about a staged single-record intent. */
  private async classifyIntent(metadata: Record<string, unknown>): Promise<'after' | 'before' | 'other'> {
    if (this.repository === null) return 'other'
    const before = typeof metadata['before'] === 'string' ? metadata['before'] : null
    const after = typeof metadata['after'] === 'string' ? metadata['after'] : null
    if (metadata['kind'] === 'write' && typeof metadata['path'] === 'string' && after !== null) {
      const actual = await this.repository.checksumAt(metadata['path'])
      if (actual === after) return 'after'
      return actual === before ? 'before' : 'other'
    }
    if (metadata['kind'] === 'move' && typeof metadata['from'] === 'string' && typeof metadata['to'] === 'string') {
      const target = await this.repository.checksumAt(metadata['to'])
      const source = await this.repository.checksumAt(metadata['from'])
      if (after !== null && target === after) return 'after'
      return source !== null && source === before && target === null ? 'before' : 'other'
    }
    if (metadata['kind'] === 'remove' && typeof metadata['path'] === 'string') {
      const actual = await this.repository.checksumAt(metadata['path'])
      if (actual === null) return 'after'
      return before !== null && actual === before ? 'before' : 'other'
    }
    return 'other'
  }

  /** Converge a staged intent: commit when done, discard only when provably not done. */
  private async settleIntent(stagedId: string, metadata: Record<string, unknown>, _failure?: unknown): Promise<void> {
    if (this.repository === null) return
    const outcome = await this.classifyIntent(metadata)
    if (outcome === 'after') {
      await this.repository.commitJournal(stagedId)
      await this.repository.flushJournal()
      return
    }
    if (outcome === 'before') {
      await this.repository.discardJournal(stagedId).catch(() => undefined)
      return
    }
    throw new ServiceError(
      ERROR_CODES.internal,
      '操作提交状态无法判定：领域数据既不符合操作前也不符合预期操作后状态，已保留历史证据，请人工核对。',
    )
  }

  /** Index refresh is derived work: its failure must not make a committed write look failed. */
  private async refreshAfterWriteQuietly(): Promise<void> {
    try {
      await this.refreshAfterWrite()
    } catch (error) {
      this.deps.logger?.warn('dsh-longterm-memory: index refresh after commit failed (index is rebuildable): %o', error)
    }
  }

  /** Shared commit protocol for single-record removal. */
  private async removeWithIntent(id: string, reason: string): Promise<void> {
    if (this.repository === null) throw new ServiceError(ERROR_CODES.internal, '仓库不可用。')
    const detail = await this.get(id)
    const metadata: Record<string, unknown> = {
      kind: 'remove',
      path: detail.relativePath,
      before: await this.repository.checksumAt(detail.relativePath),
    }
    const stagedId = await this.stageIntent(
      { at: nowIso(), op: 'delete', id, before: summarize(detail.memory), reason },
      metadata,
    )
    try {
      await this.repository.remove(id, reason, undefined, { skipJournal: true })
      await this.deps.commitBarrier?.('after-write')
    } catch (error) {
      await this.settleIntent(stagedId, metadata, error).catch(() => undefined)
      throw error
    }
    // Commit, then fire the barrier, and only afterwards archive: this is what makes
    // "committed but not yet archived" a real, testable state for remove.
    const outcome = await this.classifyIntent(metadata)
    if (outcome === 'after') {
      await this.repository.commitJournal(stagedId)
      await this.deps.commitBarrier?.('after-commit')
      await this.repository.flushJournal()
    } else if (outcome === 'before') {
      await this.repository.discardJournal(stagedId).catch(() => undefined)
    } else {
      throw new ServiceError(
        ERROR_CODES.internal,
        '操作提交状态无法判定：领域数据既不符合操作前也不符合预期操作后状态，已保留历史证据，请人工核对。',
      )
    }
    await this.refreshAfterWriteQuietly()
  }
  /** Shared commit protocol for single-record saves (transition and setPinned). */
  private async commitSingleSave(id: string, loaded: { relativePath: string; memory: Memory }, next: Memory, op: JournalEntry['op'], reason: string): Promise<void> {
    if (this.repository === null) throw new ServiceError(ERROR_CODES.internal, '仓库不可用。')
    const fromPath = loaded.relativePath
    const toPath = this.repository.predictSavePath(next)
    const metadata: Record<string, unknown> = {
      kind: 'move',
      from: fromPath,
      to: toPath,
      before: await this.repository.checksumAt(fromPath),
      after: checksum(renderMemory(next)),
    }
    const stagedId = await this.stageIntent(
      { at: nowIso(), op, id, before: summarize(loaded.memory), after: summarize(next), reason },
      metadata,
    )
    try {
      await this.repository.save(next)
      await this.deps.commitBarrier?.('after-write')
    } catch (error) {
      await this.settleIntent(stagedId, metadata, error).catch(() => undefined)
      throw error
    }
    // Commit, fire the commit barrier, and only then archive. A crash at
    // "after-commit" must leave a COMMITTED event that is not yet archived.
    const outcome = await this.classifyIntent(metadata)
    if (outcome === 'after') {
      await this.repository.commitJournal(stagedId)
      await this.deps.commitBarrier?.('after-commit')
      await this.repository.flushJournal()
    } else if (outcome === 'before') {
      await this.repository.discardJournal(stagedId).catch(() => undefined)
    } else {
      throw new ServiceError(
        ERROR_CODES.internal,
        '操作提交状态无法判定：领域数据既不符合操作前也不符合预期操作后状态，已保留历史证据，请人工核对。',
      )
    }
    await this.refreshAfterWriteQuietly()
  }
  /* --------------------------------------------------------------- reading */

  private requireIndex(): { index: MemoryIndex; root: string; layout: VaultLayout } {
    if (this.index === null || this.root === null || this.layout === null) {
      throw new ServiceError(ERROR_CODES.notInitialized, '长期记忆仓库尚未初始化，请先在管理页面完成初始化。')
    }
    return { index: this.index, root: this.root, layout: this.layout }
  }

  async exportBackup(): Promise<BackupExportResponse> {
    const { root } = this.requireIndex()
    const scan = await scanVault(root)
    const byStatus: Record<string, number> = {}
    for (const document of scan.documents) {
      byStatus[document.memory.status] = (byStatus[document.memory.status] ?? 0) + 1
    }
    return {
      schema: 'dsh-longterm-memory-backup@1',
      exportedAt: nowIso(),
      vaultPath: root,
      memories: scan.documents.map((document) => ({
        id: document.id,
        relativePath: document.relativePath,
        content: document.raw,
        title: document.memory.title,
        type: document.memory.type,
        status: document.memory.status,
      })),
      counts: { total: scan.documents.length, byStatus },
    }
  }

  previewBackupImport(payload: string): BackupImportPreview {
    const problems: string[] = []
    let parsed: unknown
    try {
      parsed = JSON.parse(payload) as unknown
    } catch {
      return {
        schema: 'dsh-longterm-memory-backup@1',
        exportedAt: null,
        vaultPath: null,
        total: 0,
        valid: 0,
        invalid: 1,
        problems: ['备份文件不是合法 JSON。'],
        candidates: [],
      }
    }
    if (parsed === null || typeof parsed !== 'object') {
      return {
        schema: 'dsh-longterm-memory-backup@1', exportedAt: null, vaultPath: null,
        total: 0, valid: 0, invalid: 1, problems: ['备份根节点不是对象。'], candidates: [],
      }
    }
    const root = parsed as Record<string, unknown>
    if (root['schema'] !== 'dsh-longterm-memory-backup@1' || !Array.isArray(root['memories'])) {
      return {
        schema: 'dsh-longterm-memory-backup@1', exportedAt: null, vaultPath: null,
        total: 0, valid: 0, invalid: 1,
        problems: ['不是本插件的备份格式，或缺少 memories 数组。'], candidates: [],
      }
    }
    const candidates: BackupImportPreview['candidates'] = []
    let invalid = 0
    for (const row of root['memories'] as unknown[]) {
      if (row === null || typeof row !== 'object') { invalid += 1; continue }
      const item = row as Record<string, unknown>
      const content = typeof item['content'] === 'string' ? item['content'] : ''
      if (content.length === 0) { invalid += 1; continue }
      try {
        const parsedMemory = parseMemoryDocument(content)
        const raw = parsedMemory.raw
        const title = typeof raw['title'] === 'string' ? raw['title'] : ''
        const type = typeof raw['type'] === 'string' ? raw['type'] : 'knowledge'
        const summary = typeof raw['summary'] === 'string' ? raw['summary'] : ''
        if (title.trim().length === 0) { invalid += 1; continue }
        candidates.push({
          id: typeof item['id'] === 'string' ? item['id'] : '',
          title,
          type,
          summary,
          tags: Array.isArray(raw['tags']) ? raw['tags'].filter((tag): tag is string => typeof tag === 'string') : [],
          evidence: typeof raw['evidence'] === 'string' ? raw['evidence'] : '',
        })
      } catch {
        invalid += 1
      }
    }
    return {
      schema: 'dsh-longterm-memory-backup@1',
      exportedAt: typeof root['exportedAt'] === 'string' ? root['exportedAt'] : null,
      vaultPath: typeof root['vaultPath'] === 'string' ? root['vaultPath'] : null,
      total: (root['memories'] as unknown[]).length,
      valid: candidates.length,
      invalid,
      problems,
      candidates: candidates.slice(0, 100),
    }
  }

  previewMarkdownImport(request: MarkdownImportRequest): MarkdownImportPreview {
    this.requireIndex()
    return parseMarkdownImports(request.files.map((file) => ({
      name: file.name,
      content: file.content,
      ...(request.project?.trim() ? { project: request.project } : {}),
      ...(request.type === undefined ? {} : { type: request.type }),
    })))
  }

  commitMarkdownImport(request: MarkdownImportCommitRequest): MarkdownImportCommitResult {
    const preview = this.previewMarkdownImport(request)
    if (this.repository === null) throw new ServiceError(ERROR_CODES.internal, '仓库不可用。')
    const existing = new Map<string, MemoryCandidate>()
    const candidatesById = new Map<string, MemoryCandidate>()
    const contentKeys = new Map<string, string>()
    for (const candidate of this.candidates) {
      existing.set(candidate.title + '\u0000' + candidate.summary, candidate)
      candidatesById.set(candidate.id, candidate)
      // Import provenance may differ while the actual memory content is identical.
      // This second map lets an explicit re-import refresh that provenance without
      // creating a duplicate review row.
      contentKeys.set(candidate.title.trim().toLowerCase() + '\u0000' + candidate.summary.trim().toLowerCase(), candidate.id)
    }
    const active = new Set<string>()
    for (const record of this.index?.records.values() ?? []) active.add(record.title + '\u0000' + record.preview)
    const candidateIds: string[] = []
    let added = 0
    let updated = 0
    let skipped = 0
    let failed = 0
    for (const candidate of preview.candidates) {
      const duplicateKey = candidate.title + '\u0000' + candidate.summary
      const contentKey = candidate.title.trim().toLowerCase() + '\u0000' + candidate.summary.trim().toLowerCase()
      const duplicateId = contentKeys.get(contentKey)
      const duplicate = existing.get(duplicateKey) ?? (duplicateId === undefined ? undefined : candidatesById.get(duplicateId))
      if (duplicate !== undefined) {
        if (request.duplicatePolicy !== 'update-inbox') {
          skipped += 1
          continue
        }
        // Re-import refreshes provenance on a pending review item only. It never
        // widens visibility, changes the decision, or promotes anything.
        duplicate.tags = [...new Set([...duplicate.tags, ...candidate.tags])]
        duplicate.evidence = candidate.evidence
        duplicate.reason = candidate.reason
        duplicate.project = candidate.project
        candidateIds.push(duplicate.id)
        updated += 1
        continue
      }
      if (active.has(candidate.title + '\u0000' + candidate.summary)) {
        skipped += 1
        continue
      }
      try {
        const accepted = this.addCandidate({
          type: candidate.type,
          title: candidate.title,
          summary: candidate.summary,
          tags: candidate.tags,
          confidence: candidate.confidence,
          evidence: candidate.evidence,
          reason: candidate.reason,
          ...(candidate.project === undefined ? {} : { project: candidate.project }),
        })
        candidateIds.push(accepted.id)
        added += 1
        const inserted: MemoryCandidate = {
          id: accepted.id,
          type: candidate.type,
          title: candidate.title,
          summary: candidate.summary,
          tags: candidate.tags,
          confidence: candidate.confidence,
          importance: 50,
          sourceSessions: [],
          evidence: candidate.evidence,
          reason: candidate.reason,
          relatedIds: [],
          decision: { action: 'inbox', rationale: '等待用户确认' },
          createdAt: nowIso(),
          sourceChannels: ['desktop'],
          visibility: DEFAULT_VISIBILITY,
          ...(candidate.project === undefined ? {} : { project: candidate.project }),
        }
        existing.set(duplicateKey, inserted)
        candidatesById.set(inserted.id, inserted)
        contentKeys.set(contentKey, inserted.id)
      } catch {
        failed += 1
      }
    }
    if (updated > 0) void this.persistCandidates()
    return { added, updated, skipped, failed, candidateIds, problems: preview.problems }
  }

  commitBackupImport(payload: string): BackupImportResult {
    const preview = this.previewBackupImport(payload)
    const existing = new Map<string, MemoryCandidate>()
    for (const candidate of this.candidates) existing.set(candidate.title + '\u0000' + candidate.summary, candidate)
    for (const record of this.index?.records.values() ?? []) {
      existing.set(record.title + '\u0000' + record.preview, {
        id: record.id, type: record.type as MemoryType, title: record.title, summary: record.preview,
        tags: record.tags, confidence: record.confidence as Confidence, importance: record.importance,
        sourceSessions: [], evidence: '', createdAt: record.createdAt,
        reason: '', relatedIds: [], decision: { action: 'inbox', rationale: '' },
      } as MemoryCandidate)
    }
    const candidateIds: string[] = []
    let skipped = 0
    let failed = 0
    for (const candidate of preview.candidates) {
      if (existing.has(candidate.title + '\u0000' + candidate.summary)) { skipped += 1; continue }
      try {
        const added = this.addCandidate({
          type: (MEMORY_TYPES as readonly string[]).includes(candidate.type) ? candidate.type as MemoryType : 'knowledge',
          title: candidate.title,
          summary: candidate.summary,
          tags: candidate.tags,
          evidence: candidate.evidence.length > 0 ? candidate.evidence : '从 JSON 备份导入',
          reason: '从 JSON 备份导入，等待确认',
        })
        candidateIds.push(added.id)
        existing.set(candidate.title + '\u0000' + candidate.summary, { ...candidate, id: added.id } as MemoryCandidate)
      } catch {
        failed += 1
      }
    }
    return { added: candidateIds.length, skipped, failed, candidateIds }
  }

  async overview(): Promise<OverviewResponse> {
    const { index, root } = this.requireIndex()
    await this.refreshDiagnostics()
    const outOfSync = [...this.desynced.keys()]
    const duplicates = (await scanVault(root)).duplicates
    const vault = await this.buildVaultInfo()
    if (vault === null) throw new ServiceError(ERROR_CODES.notInitialized, '仓库信息不可用。')

    const records = [...index.records.values()]
    const stats = await collectStats(
      records.map((record) => ({ type: record.type, status: record.status, pinned: record.pinned })),
      outOfSync.length,
    )
    return {
      vault: { ...vault, stats },
      recentCreated: top(records, (record) => Date.parse(record.createdAt), 8),
      recentUpdated: top(records, (record) => Date.parse(record.updatedAt), 8),
      pending: records.filter((record) => record.status === 'pending').map(wrapHit),
      problems: records
        .filter((record) => record.status === 'conflict' || record.status === 'superseded')
        .map(wrapHit),
      tags: tagCounts(index),
      projects: projectCounts(records),
      outOfSync,
      duplicates,
      health: healthFromRecords(records),
      recallAudit: await this.recentRecallAudit(8),
      busy: this.busy,
    }
  }

  search(request: SearchRequest): SearchResponse {
    const { index } = this.requireIndex()
    const started = Date.now()
    const filters: QueryFilters = { ...(request.filters ?? {}) }
    if (request.includeNonCurrent === false) {
      const requested = filters.statuses
      filters.statuses =
        requested === undefined || requested.length === 0
          ? ['active']
          : requested.filter((status) => status === 'active')
      if (filters.statuses.length === 0) filters.statuses = ['active']
    }
    const hits = queryIndexCompat(index, request.text, filters, request.limit)
    return {
      hits: hits.map(toWireHit),
      total: hits.length,
      tookMs: Date.now() - started,
      indexRefreshed: false,
    }
  }

  /**
   * Ranked search for the `memory_search` tool (0.5.0).
   *
   * `search()` keeps its 0.4.1 contract for the management page: a person typing in
   * the UI gets the plain lexical list they are used to. The model gets this path
   * instead, where a memory can also be reached through a relation the user wrote,
   * and where the trace explains which channel found what.
   */
  searchRanked(
    request: SearchRequest,
    options: { strategy?: RecallStrategy } = {},
  ): { hits: SearchHit[]; trace: RecallTrace; omitted: number } {
    const { index } = this.requireIndex()
    const filters: QueryFilters = { ...(request.filters ?? {}) }
    const activeOnly = request.includeNonCurrent === false
    if (activeOnly) {
      const requested = filters.statuses
      filters.statuses =
        requested === undefined || requested.length === 0
          ? ['active']
          : requested.filter((status) => status === 'active')
      if (filters.statuses.length === 0) filters.statuses = ['active']
    }
    const limit = Math.max(1, Math.min(50, Math.trunc(request.limit ?? 10)))
    const strategy = options.strategy ?? this.settings.recallStrategy ?? 'hybrid'
    const plan = buildRecallPlan({
      index,
      query: request.text ?? '',
      limit,
      strategy,
      filters,
      activeOnly,
      // The tool is an explicit lookup: a single shared character is a poor hit but
      // a human asked for it, so the noise floor is not applied here.
      requireRelevance: false,
    })
    const hits = plan.candidates.map((candidate) => candidate.hit)
    const trace = this.buildTrace(plan, 'tool', hits.map((hit) => hit.record.id), 0)
    return { hits, trace, omitted: plan.omitted }
  }

  /** The link graph for the current index. Derived on read; nothing is persisted. */
  links(): LinkGraphResponse {
    const { index } = this.requireIndex()
    return buildLinkGraph(index)
  }

  /**
   * Recompute inferred links for every memory.
   *
   * This is the backfill for a vault written before auto-linking existed. It only
   * rewrites notes whose generated block actually changes, so a second run is a
   * no-op and the journal stays readable.
   */
  async relink(): Promise<{ scanned: number; changed: number; links: number }> {
    const { index } = this.requireIndex()
    if (this.repository === null) throw new ServiceError(ERROR_CODES.internal, '仓库不可用。')
    let changed = 0
    let links = 0
    for (const id of [...index.records.keys()]) {
      const loaded = await this.repository.load(id)
      if (loaded === null) continue
      const next = refreshAutoLinks(loaded.memory, index)
      const before = JSON.stringify(loaded.memory.relatedAuto ?? [])
      const after = JSON.stringify(next.relatedAuto ?? [])
      if (before === after) continue
      await this.repository.save(next)
      await this.repository.journal({
        at: nowIso(),
        op: 'update',
        id,
        before: summarize(loaded.memory),
        after: summarize(next),
        reason: '自动补全记忆关联链接',
      })
      changed += 1
      links += next.relatedAuto?.length ?? 0
    }
    if (changed > 0) await this.refreshAfterWrite()
    return { scanned: index.records.size, changed, links }
  }

  async get(id: string): Promise<GetResponse> {
    const { index, root } = this.requireIndex()
    const record = index.records.get(id)
    if (record === undefined) throw new ServiceError(ERROR_CODES.notFound, `未找到记忆 ${id}。`)
    const absolute = join(root, record.path.split('/').join('\\'))
    const raw = await readTextIfExists(absolute)
    if (raw === null) {
      throw new ServiceError(ERROR_CODES.notFound, `记忆文件已不存在：${record.path}。请重建索引。`, absolute)
    }
    const scanned = await scanVault(root)
    const document = scanned.documents.find((entry) => entry.id === id)
    if (document === undefined) {
      throw new ServiceError(ERROR_CODES.notFound, `记忆文件无法解析：${record.path}。`, absolute)
    }
    const history = (await this.repository?.history(id, 50)) ?? []
    const recallable = record.status === 'active' && record.confidence !== 'low'
    return {
      memory: document.memory,
      raw,
      relativePath: record.path,
      absolutePath: absolute,
      history,
      related: relatedFor(index, id).map(toWireHit),
      recallable,
      recallNote: recallable
        ? '该记忆处于 active 状态，会参与后续会话的检索与注入。'
        : record.status !== 'active'
          ? `该记忆状态为 ${record.status}，不会作为当前事实注入；它仍可被检索和查阅。`
          : '该记忆置信度为 low，需确认后才会参与注入。',
    }
  }

  async readRaw(id: string): Promise<{ relativePath: string; content: string; checksum: string }> {
    const { index, root } = this.requireIndex()
    const record = index.records.get(id)
    if (record === undefined) throw new ServiceError(ERROR_CODES.notFound, `未找到记忆 ${id}。`)
    const absolute = join(root, record.path.split('/').join('\\'))
    const content = await readTextIfExists(absolute)
    if (content === null) throw new ServiceError(ERROR_CODES.notFound, `记忆文件已不存在：${record.path}。`)
    // Fingerprint the file that was just read, not the indexed fingerprint: after
    // an external edit the index is stale, and returning the stale value made the
    // "reload then write" retry fail with the same conflict forever.
    return { relativePath: record.path, content, checksum: checksum(content) }
  }

  async history(id: string | undefined, limit = 100): Promise<JournalEntry[]> {
    this.requireIndex()
    return (await this.repository?.history(id, Math.max(1, Math.min(500, limit)))) ?? []
  }

  /**
   * Group adjacent journal rows into one user-visible change set.
   *
   * The journal itself stays append-only and unchanged. Grouping is intentionally
   * conservative: only consecutive rows with the same instant, source and related
   * ids are merged, which is exactly how one merge emits its merge/supersede rows.
   */
  async journalChangeSets(id: string | undefined, limit = 100): Promise<JournalChangeSet[]> {
    const rows = await this.history(id, Math.min(500, Math.max(20, limit * 3)))
    return groupJournalChangeSets(rows).slice(0, Math.max(1, Math.min(200, limit)))
  }

  /* --------------------------------------------------------------- writing */

  /**
   * Save a memory from the management UI.
   *
   * Creates when `id` is absent, otherwise updates in place while preserving
   * `created_at` and appending a change record with a bounded before/after
   * summary.
   */
  async save(request: SaveRequest): Promise<SaveResponse> {
    const { index, root } = this.requireIndex()
    if (this.repository === null) throw new ServiceError(ERROR_CODES.internal, '仓库不可用。')
    validateSaveRequest(request)

    const existing = request.id !== undefined ? index.records.get(request.id) : undefined
    const createdAt = existing !== undefined ? existing.createdAt : nowIso()
    const repairs: string[] = []
    const warnings: string[] = []

    const previousMemory = existing !== undefined ? (await this.repository.load(existing.id))?.memory : undefined
    const tags = [...new Set([...request.tags, TYPE_DESCRIPTORS[request.type].defaultTag])]
    const memory: Memory = {
      id: existing?.id ?? newMemoryId(),
      type: request.type,
      status: request.status ?? (existing !== undefined ? (existing.status as MemoryStatus) : 'active'),
      createdAt,
      updatedAt: nowIso(),
      title: request.title.trim(),
      tags,
      confidence: request.confidence,
      importance: clamp(request.importance, 0, 100),
      pinned: request.pinned ?? (existing?.pinned ?? false),
      sourceSessions: request.sourceSessions ?? [],
      // Provenance accumulates: a memory that both interfaces have touched says so.
      sourceChannels: [...new Set([...(previousMemory?.sourceChannels ?? []), ...(request.sourceChannels ?? [])])],
      // Access never widens implicitly: an explicit request wins, then the stored
      // value, then the restrictive default.
      visibility: request.visibility ?? previousMemory?.visibility ?? DEFAULT_VISIBILITY,
      supersedes: previousMemory?.supersedes ?? [],
      ...(request.project === undefined
        ? previousMemory?.project === undefined ? {} : { project: previousMemory.project }
        : request.project.trim().length === 0 ? {} : { project: request.project.trim().slice(0, 200) }),
      conflictsWith: previousMemory?.conflictsWith ?? [],
      aliases: request.aliases ?? previousMemory?.aliases ?? [],
      evidence: request.evidence ?? previousMemory?.evidence ?? '',
      schemaVersion: 1,
      summary: request.summary,
      sections: previousMemory?.sections ?? [],
      related: previousMemory?.related ?? [],
      relatedAuto: previousMemory?.relatedAuto ?? [],
      // Preserve whatever the plugin does not own, so a field edit from the UI does
      // not re-serialize the note and drop the user's own metadata or paragraphs.
      ...(previousMemory?.extraFrontmatter === undefined ? {} : { extraFrontmatter: previousMemory.extraFrontmatter }),
      ...(previousMemory?.preservedBody === undefined ? {} : { preservedBody: previousMemory.preservedBody }),
      ...(previousMemory?.preservedSource === undefined ? {} : { preservedSource: previousMemory.preservedSource }),
    }
    if (previousMemory?.supersededBy !== undefined) memory.supersededBy = previousMemory.supersededBy

    // Links are inferred on create, and on later edits only while the note still
    // carries the generated block — deleting that block is how a user opts out.
    if (previousMemory === undefined || (previousMemory.relatedAuto?.length ?? 0) > 0) {
      memory.relatedAuto = suggestAutoLinks(memory, index)
    }

    // Commit boundary: stage the history event durably BEFORE the domain write. If the
    // event cannot be secured, abort with no memory written; if the write then fails,
    // discard the staged event so it never appears as committed history.
    const willCreate = existing === undefined
    const historyReason = request.reason ?? (willCreate ? '用户在管理页面新建记忆' : '用户在管理页面编辑记忆')
    const historyEntry = {
      at: nowIso(),
      op: willCreate ? 'create' : 'update',
      id: memory.id,
      ...(previousMemory === undefined ? {} : { before: summarize(previousMemory) }),
      after: summarize(memory),
      reason: historyReason,
    }
    // Persist the commit evidence with the intent: target path plus the checksums of
    // the pre-write and expected post-write state, so recovery can decide later.
    const predictedPath = this.repository.predictSavePath(memory)
    const targetAbsolute = resolve(root, predictedPath)
    const previousRaw = await readTextIfExists(targetAbsolute)
    const beforeChecksum = previousRaw === null ? null : checksum(previousRaw)
    const afterChecksum = checksum(renderMemory(memory))
    ;(historyEntry as Record<string, unknown>)['saveMetadata'] = {
      kind: 'save',
      path: predictedPath,
      before: beforeChecksum,
      after: afterChecksum,
    }
    const stagedEventId = await this.repository.stageJournal(historyEntry as never)
    await this.deps.commitBarrier?.('after-stage')
    let saved: Awaited<ReturnType<MemoryRepository['save']>>
    try {
      saved = await this.repository.save(memory, request.reason === undefined ? {} : { reason: request.reason })
    } catch (error) {
      // Classify instead of blindly discarding: if the write actually landed, the
      // operation DID commit and its history must survive.
      const currentRaw = await readTextIfExists(targetAbsolute)
      const currentChecksum = currentRaw === null ? null : checksum(currentRaw)
      if (currentChecksum === afterChecksum) {
        // The write landed: converge the history and report success. A failure here
        // would invite a duplicate retry for data that is already committed.
        await this.repository.commitJournal(stagedEventId)
        await this.repository.flushJournal()
        return { id: memory.id, created: existing === undefined, repairs, warnings }
      }
      if (currentChecksum === beforeChecksum) {
        await this.repository.discardJournal(stagedEventId).catch(() => undefined)
      }
      throw error
    }
    await this.deps.commitBarrier?.('after-write')
    await this.repository.commitJournal(stagedEventId)
    await this.deps.commitBarrier?.('after-commit')
    await this.repository.flushJournal()
    await this.refreshAfterWriteQuietly()
    if (saved.movedFrom !== null) warnings.push(`文件已从 ${saved.movedFrom} 移动到 ${saved.document.relativePath}。`)
    void root
    return { id: memory.id, created: saved.created, repairs, warnings }
  }

  async writeRaw(id: string, content: string, expectedChecksum: string): Promise<{ repairs: string[]; warnings: string[] }> {
    if (this.repository === null) throw new ServiceError(ERROR_CODES.internal, '仓库不可用。')
    const before = await this.get(id)
    const metadata: Record<string, unknown> = {
      kind: 'write',
      path: before.relativePath,
      before: await this.repository.checksumAt(before.relativePath),
      after: checksum(this.repository.previewRawContent(content)),
    }
    const stagedId = await this.stageIntent(
      {
        at: nowIso(),
        op: 'update',
        id,
        before: summarize(before.memory),
        after: '直接编辑 Markdown 原文',
        reason: '用户在管理页面直接编辑 Markdown',
      },
      metadata,
    )
    let result: Awaited<ReturnType<MemoryRepository['writeRaw']>>
    try {
      result = await this.repository.writeRaw(id, content, { expectedChecksum, reason: '用户在管理页面直接编辑 Markdown' })
      await this.deps.commitBarrier?.('after-write')
    } catch (error) {
      await this.settleIntent(stagedId, metadata, error).catch(() => undefined)
      if (error instanceof FsError && error.message.includes('已被其他程序修改')) {
        throw new ServiceError(ERROR_CODES.conflict, error.message, error.path)
      }
      throw error
    }
    // The write succeeded, so the intent is committed by definition: mark it directly
    // instead of re-deriving it from a re-rendered checksum.
    await this.repository.commitJournal(stagedId)
    await this.deps.commitBarrier?.('after-commit')
    await this.repository.flushJournal()
    await this.refreshAfterWriteQuietly()
    return { repairs: result.repairs, warnings: [] }
  }

  /**
   * Confirm a queued candidate (or a pending note). `visibility` is the only
   * way a QQ-originated memory becomes `shared`, and it must be passed
   * explicitly by the management UI — confirming without it keeps the
   * conservative `qq-private` scope. Silent widening is exactly the leak
   * design §六 forbids.
   */
  async confirm(
    id: string,
    reason = '用户确认该记忆有效',
    visibility?: MemoryVisibility,
  ): Promise<{ id: string }> {
    if (visibility !== undefined && !isMemoryVisibility(visibility)) {
      throw new ServiceError(ERROR_CODES.invalid, `未知共享范围：${String(visibility)}`)
    }
    const candidate = this.candidates.find((entry) => entry.id === id)
    const result = candidate !== undefined
      ? await this.confirmCandidate(candidate, reason, visibility)
      : await this.transition(id, 'active', reason, visibility)
    await this.persistCandidates()
    return result
  }

  /**
   * Apply a user confirmation to an Inbox candidate.
   *
   * Candidates are not memory files yet (`MemoryCandidate` is the pre-file
   * shape), so `transition()` cannot find them in the index — which is why the
   * Inbox buttons used to fail with `not-found`. The comparison the extractor
   * made when parking the candidate is re-derived against the current index:
   *
   * - a new fact is written as an `active` note;
   * - a supplement or a duplicate is folded into the memory it belongs to
   *   (text already present is not appended twice);
   * - a contradiction keeps both sides, with the new note recording the
   *   conflict target.
   *
   * The candidate then leaves the Inbox in every successful branch.
   */
  private async confirmCandidate(
    candidate: MemoryCandidate,
    reason: string,
    visibility?: MemoryVisibility,
  ): Promise<{ id: string }> {
    if (this.repository === null) throw new ServiceError(ERROR_CODES.internal, '仓库不可用。')
    const { index } = this.requireIndex()
    const comparison = compareCandidate(candidate, viewsFromIndex(index))
    const confidence: Confidence = candidate.confidence === 'low' ? 'medium' : candidate.confidence
    // An explicit review decision wins; otherwise keep the candidate's own
    // conservative scope. Never invent `shared`.
    const scope = visibility ?? (isMemoryVisibility(candidate.visibility) ? candidate.visibility : DEFAULT_VISIBILITY)
    const confirmed: MemoryCandidate = {
      ...candidate,
      confidence,
      decision: comparison.decision,
      visibility: scope,
      sourceChannels: [...(candidate.sourceChannels ?? [])],
    }

    const targetId =
      comparison.decision.action === 'update'
        ? comparison.decision.targetId
        : comparison.decision.action === 'merge'
          ? comparison.decision.targetIds[0]
          : undefined

    if (targetId !== undefined) {
      const loaded = await this.repository.load(targetId)
      if (loaded !== null) {
        const before = loaded.memory
        const next: Memory = {
          ...before,
          summary: appendUnique(before.summary, confirmed.summary),
          // Do not rewrite `evidence` here: existing notes carry a multi-line
          // block scalar, and the in-place frontmatter editor deliberately
          // refuses to rewrite multi-line scalars. The candidate's provenance is
          // preserved through `sourceSessions` and the journal instead.
          sourceSessions: [...new Set([...before.sourceSessions, ...confirmed.sourceSessions])],
          sourceChannels: [...new Set([...before.sourceChannels, ...(confirmed.sourceChannels ?? [])])],
          tags: [...new Set([...before.tags, ...confirmed.tags])],
          confidence: before.confidence === 'low' ? 'medium' : before.confidence,
          // Only an explicit review decision may widen an existing memory.
          visibility: visibility ?? before.visibility,
          updatedAt: nowIso(),
        }
        if ((next.relatedAuto?.length ?? 0) > 0) next.relatedAuto = suggestAutoLinks(next, index)
        await this.repository.save(next)
        await this.repository.journal({
          at: nowIso(),
          op: 'update',
          id: before.id,
          before: summarize(before),
          after: summarize(next),
          reason: `${reason}（候选记忆${comparison.decision.action === 'merge' ? '判定为重复，已合并' : '判定为补充，已并入'}）`,
        })
        this.candidates = this.candidates.filter((entry) => entry.id !== candidate.id)
        await this.refreshAfterWrite()
        return { id: before.id }
      }
    }

    const memory = this.memoryFromCandidate(confirmed, 'active', scope)
    if (comparison.decision.action === 'conflict') memory.conflictsWith = [comparison.decision.targetId]
    memory.relatedAuto = suggestAutoLinks(memory, index)
    await this.repository.save(memory)
    await this.repository.journal({
      at: nowIso(),
      op: 'create',
      id: memory.id,
      after: summarize(memory),
      reason: `${reason}（候选记忆：${candidate.reason}）`,
    })
    this.candidates = this.candidates.filter((entry) => entry.id !== candidate.id)
    await this.refreshAfterWrite()
    return { id: memory.id }
  }

  async setStatus(id: string, status: MemoryStatus, reason?: string): Promise<{ id: string }> {
    if (!(MEMORY_STATUSES as readonly string[]).includes(status)) {
      throw new ServiceError(ERROR_CODES.invalid, `未知状态：${String(status)}`)
    }
    return this.transition(id, status, reason ?? `用户将状态改为 ${status}`)
  }

  private async transition(
    id: string,
    status: MemoryStatus,
    reason: string,
    visibility?: MemoryVisibility,
  ): Promise<{ id: string }> {
    const { index } = this.requireIndex()
    if (this.repository === null) throw new ServiceError(ERROR_CODES.internal, '仓库不可用。')
    const record = index.records.get(id)
    if (record === undefined) throw new ServiceError(ERROR_CODES.notFound, `未找到记忆 ${id}。`)
    const loaded = await this.repository.load(id)
    if (loaded === null) throw new ServiceError(ERROR_CODES.notFound, `记忆文件无法加载：${id}。`)

    const before = loaded.memory
    const next: Memory = {
      ...before,
      status,
      updatedAt: nowIso(),
      ...(visibility === undefined ? {} : { visibility }),
    }
    // Confirming a low-confidence memory is an explicit act of trust.
    if (status === 'active' && before.confidence === 'low') next.confidence = 'medium'
    await this.commitSingleSave(id, loaded, next, statusToOp(status), reason)
    return { id }
  }

  async setPinned(id: string, pinned: boolean): Promise<{ id: string }> {
    const { index } = this.requireIndex()
    if (this.repository === null) throw new ServiceError(ERROR_CODES.internal, '仓库不可用。')
    const record = index.records.get(id)
    if (record === undefined) throw new ServiceError(ERROR_CODES.notFound, `未找到记忆 ${id}。`)
    const loaded = await this.repository.load(id)
    if (loaded === null) throw new ServiceError(ERROR_CODES.notFound, `记忆文件无法加载：${id}。`)
    const before = loaded.memory
    const next: Memory = { ...before, pinned, updatedAt: nowIso() }
    await this.commitSingleSave(id, loaded, next, 'update', pinned ? '用户置顶该记忆' : '用户取消置顶')
    return { id }
  }

  /**
   * WP-6 sharing review (design §六: "旧记忆的迁移不能默认全部设置为 shared").
   * Read-only listing for the opt-in wizard. There is deliberately NO bulk
   * endpoint — every row must be confirmed on its own.
   */
  visibilityReview(): VisibilityReviewResponse {
    const { index } = this.requireIndex()
    const byVisibility: Record<MemoryVisibility, number> = {
      shared: 0,
      'desktop-private': 0,
      'qq-private': 0,
      'wechat-private': 0,
    }
    const rows: VisibilityReviewRow[] = []
    for (const record of index.records.values()) {
      const value = record.visibility
      const visibility: MemoryVisibility = isMemoryVisibility(value) ? value : DEFAULT_VISIBILITY
      byVisibility[visibility] += 1
      rows.push({
        id: record.id,
        title: record.title,
        type: (MEMORY_TYPES as readonly string[]).includes(record.type)
          ? record.type as MemoryType : 'knowledge',
        status: (MEMORY_STATUSES as readonly string[]).includes(record.status)
          ? record.status as MemoryStatus : 'active',
        visibility,
        sourceChannels: Array.isArray(record.sourceChannels)
          ? record.sourceChannels.filter(isMemoryChannel)
          : [],
        updatedAt: record.updatedAt,
      })
    }
    rows.sort((a, b) => a.updatedAt.localeCompare(b.updatedAt) || a.id.localeCompare(b.id))
    return { rows, byVisibility }
  }

  /** Opt-in, single-record visibility change. `shared` is never a default. */
  async setVisibility(
    id: string,
    visibility: MemoryVisibility,
    reason = '用户在管理中心逐条调整共享范围',
  ): Promise<{ id: string; changed: boolean }> {
    if (!isMemoryVisibility(visibility)) {
      throw new ServiceError(ERROR_CODES.invalid, `未知共享范围：${String(visibility)}`)
    }
    const { index } = this.requireIndex()
    if (this.repository === null) throw new ServiceError(ERROR_CODES.internal, '仓库不可用。')
    if (index.records.get(id) === undefined) throw new ServiceError(ERROR_CODES.notFound, `未找到记忆 ${id}。`)
    const loaded = await this.repository.load(id)
    if (loaded === null) throw new ServiceError(ERROR_CODES.notFound, `记忆文件无法加载：${id}。`)
    const before = loaded.memory
    if (before.visibility === visibility) return { id, changed: false }
    const next: Memory = { ...before, visibility, updatedAt: nowIso() }
    await this.commitSingleSave(id, loaded, next, 'update', `${reason}（${before.visibility} → ${visibility}）`)
    return { id, changed: true }
  }

  /**
   * Delete a memory. `confirm` must be literally `true`; the UI only sends it
   * after a second confirmation, and this method refuses anything else so a
   * programming mistake cannot destroy data silently.
   */
  async remove(id: string, confirm: boolean, reason = '用户在管理页面删除记忆'): Promise<{ id: string }> {
    if (confirm !== true) {
      throw new ServiceError(ERROR_CODES.invalid, '删除需要二次确认；请求中未携带确认标记。')
    }
    if (this.repository === null) throw new ServiceError(ERROR_CODES.internal, '仓库不可用。')
    await this.removeWithIntent(id, reason)
    this.candidates = this.candidates.filter((candidate) => candidate.id !== id)
    await this.persistCandidates()
    return { id }
  }

  async reject(id: string, reason = '用户拒绝该候选记忆', keepFile = false): Promise<{ id: string }> {
   try {
    const candidate = this.candidates.find((entry) => entry.id === id)
    if (candidate !== undefined) {
      // A rejected candidate is not a memory file: dropping it from the Inbox is
      // the whole operation. `keepFile` explicitly asks for a durable note, so
      // materialize it as pending and archive that.
      if (!keepFile) {
        this.candidates = this.candidates.filter((entry) => entry.id !== id)
        return { id }
      }
      await this.materializeCandidate(id)
      return await this.transition(id, 'archived', reason)
    }
    const { index } = this.requireIndex()
    const record = index.records.get(id)
    if (record === undefined) throw new ServiceError(ERROR_CODES.notFound, `未找到记忆 ${id}。`)
    this.candidates = this.candidates.filter((candidate) => candidate.id !== id)
    if (keepFile) return this.transition(id, 'archived', reason)
    if (this.repository === null) throw new ServiceError(ERROR_CODES.internal, '仓库不可用。')
    await this.removeWithIntent(id, reason)
    return { id }
   } finally {
    await this.persistCandidates()
   }
  }

  /** Fold several memories into one survivor. */
  private async applyMergePlan(plan: MergeOperationPlan): Promise<{ id: string; mergedIds: string[] }> {
    if (this.repository === null) throw new ServiceError(ERROR_CODES.internal, '仓库不可用。')
    for (const step of plan.steps) {
      const atFrom = await this.repository.checksumAt(step.from)
      const atTo = step.to === step.from ? atFrom : await this.repository.checksumAt(step.to)
      if (atTo === step.after) continue
      if (atFrom === step.before) {
        await this.repository.save(step.memory)
        await this.deps.commitBarrier?.(step.id === plan.survivorId ? 'after-survivor' : 'after-other')
        continue
      }
      throw new ServiceError(
        ERROR_CODES.internal,
        '多记录操作状态无法判定：参与记录与操作清单的预期状态不一致。操作意图与原始数据均已保留，请人工核对。',
      )
    }
    for (const event of plan.events) {
      await this.repository.journal({ ...event.entry, eventId: event.eventId } as never)
    }
    await this.deps.commitBarrier?.('after-commit')
    await this.repository.clearOperation(plan.operationId)
    return plan.result
  }

  private async recoverOperations(): Promise<void> {
    if (this.repository === null) return
    for (const raw of await this.repository.readOperationPlans()) {
      const plan = raw as unknown as MergeOperationPlan
      try {
        await this.applyMergePlan(plan)
      } catch (error) {
        this.repository.noteConflict(
          `operationId ${plan.operationId}: 恢复失败（${error instanceof Error ? error.message : String(error)}）`,
        )
      }
    }
  }
  async merge(request: MergeRequest, reason?: string): Promise<{ id: string; mergedIds: string[] }> {
    validateMergeRequest(request)
    const { index } = this.requireIndex()
    if (this.repository === null) throw new ServiceError(ERROR_CODES.internal, '仓库不可用。')
    const ids = [...new Set(request.ids)]
    if (ids.length < 2) throw new ServiceError(ERROR_CODES.invalid, '合并至少需要两条记忆。')
    const survivorId = request.targetId ?? ids[0]
    if (survivorId === undefined) throw new ServiceError(ERROR_CODES.invalid, '未指定保留的记忆。')

    const loaded = new Map<string, Memory>()
    const paths = new Map<string, string>()
    for (const id of ids) {
      const document = await this.repository.load(id)
      if (document === null) throw new ServiceError(ERROR_CODES.notFound, `记忆无法加载：${id}`)
      loaded.set(id, document.memory)
      paths.set(id, document.relativePath)
    }
    const survivor = loaded.get(survivorId)
    if (survivor === undefined) throw new ServiceError(ERROR_CODES.notFound, `保留项无法加载：${survivorId}`)

    const others = ids.filter((id) => id !== survivorId)
    const mergedSummary = [survivor.summary, ...others.map((id) => loaded.get(id)?.summary ?? '')]
      .map((part) => part.trim())
      .filter((part) => part.length > 0)
      .join('\n\n')
    const mergedTags = [...new Set(ids.flatMap((id) => loaded.get(id)?.tags ?? []))]
    const mergedAliases = [...new Set(ids.flatMap((id) => loaded.get(id)?.aliases ?? []))]
    const mergedSessions = [...new Set(ids.flatMap((id) => loaded.get(id)?.sourceSessions ?? []))]
    const mergedEvidence = ids
      .map((id) => {
        const memory = loaded.get(id)
        return memory === undefined ? '' : `### ${memory.id}\n${memory.evidence}`
      })
      .filter((part) => part.length > 0)
      .join('\n\n')

    const next: Memory = {
      ...survivor,
      summary: mergedSummary,
      tags: mergedTags,
      aliases: mergedAliases,
      sourceSessions: mergedSessions,
      evidence: mergedEvidence,
      supersedes: [...new Set([...survivor.supersedes, ...others])],
      updatedAt: nowIso(),
      // A merge is a deliberate act, so the survivor becomes current fact.
      status: 'active',
      confidence: survivor.confidence === 'low' ? 'medium' : survivor.confidence,
    }
    next.relatedAuto = suggestAutoLinks(next, index)
    // Persist the complete plan before the first domain write, then execute it
    // idempotently. Recovery replays the same plan from disk; it never recomputes a
    // different merge result.
    const mergeReason = reason ?? request.reason ?? '用户在管理页面合并重复记忆'
    const operationId = `op_merge_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`
    const survivorFrom = paths.get(survivorId) as string
    const steps: MergePlanStep[] = [
      {
        id: survivorId,
        from: survivorFrom,
        to: this.repository.predictSavePath(next),
        before: await this.repository.checksumAt(survivorFrom),
        after: checksum(renderMemory(next)),
        memory: next,
      },
    ]
    for (const id of others) {
      const memory = loaded.get(id)
      if (memory === undefined) continue
      const retired: Memory = { ...memory, status: 'superseded', supersededBy: survivorId, updatedAt: next.updatedAt }
      const from = paths.get(id) as string
      steps.push({
        id,
        from,
        to: this.repository.predictSavePath(retired),
        before: await this.repository.checksumAt(from),
        after: checksum(renderMemory(retired)),
        memory: retired,
      })
    }
    const events: MergePlanEvent[] = [
      {
        eventId: `${operationId}:merge`,
        entry: { at: next.updatedAt, op: 'merge', id: survivorId, before: summarize(survivor), after: summarize(next), reason: mergeReason, related: others },
      },
      ...others.map((id) => {
        const memory = loaded.get(id) as Memory
        const retired = steps.find((step) => step.id === id)?.memory as Memory
        return {
          eventId: `${operationId}:supersede:${id}`,
          entry: { at: next.updatedAt, op: 'supersede', id, before: summarize(memory), after: summarize(retired), reason: `合并到 ${survivorId}`, related: [survivorId] },
        }
      }),
    ]
    const plan: MergeOperationPlan = {
      operationId,
      at: nowIso(),
      kind: 'merge',
      survivorId,
      steps,
      events,
      result: { id: survivorId, mergedIds: others },
    }
    await this.repository.stageOperation(plan as unknown as Record<string, unknown>)
    const result = await this.applyMergePlan(plan)
    await this.refreshAfterWrite()
    return result
  }

  /**
   * Resolve a flagged contradiction.
   *
   * The losing side is archived rather than deleted, because the fact that two
   * sources disagreed, and when, is itself worth keeping.
   */
  async resolveConflict(id: string, strategy: 'keep' | 'merge' | 'both', otherIds: string[], reason?: string): Promise<{ id: string; archived: string[] }> {
    if (strategy !== 'keep' && strategy !== 'merge' && strategy !== 'both') {
      throw new ServiceError(ERROR_CODES.invalid, `未知的冲突处理策略：${String(strategy)}`)
    }
    const { index } = this.requireIndex()
    if (this.repository === null) throw new ServiceError(ERROR_CODES.internal, '仓库不可用。')
    const kept = index.records.get(id)
    if (kept === undefined) throw new ServiceError(ERROR_CODES.notFound, `未找到记忆 ${id}。`)

    if (strategy === 'merge') {
      const result = await this.merge({ ids: [id, ...otherIds], targetId: id, ...(reason === undefined ? {} : { reason }) })
      return { id: result.id, archived: result.mergedIds }
    }

    const archived: string[] = []
    if (strategy === 'keep') {
      for (const otherId of otherIds) {
        if (otherId === id) continue
        await this.transition(otherId, 'archived', reason ?? `用户在冲突处理中归档了 ${otherId}`)
        archived.push(otherId)
      }
    }
    // `both` clears the conflict flag and keeps every side, with the
    // disagreement recorded in metadata rather than acted upon.
    const document = await this.repository.load(id)
    if (document === null) throw new ServiceError(ERROR_CODES.notFound, `记忆无法加载：${id}`)
    const before = document.memory
    const next: Memory = {
      ...before,
      status: 'active',
      conflictsWith: strategy === 'both' ? [...new Set([...before.conflictsWith, ...otherIds])] : [],
      updatedAt: nowIso(),
      evidence:
        strategy === 'both'
          ? `${before.evidence}\n\n冲突未裁决（保留双方）：${otherIds.join('、')}`
          : `${before.evidence}\n\n冲突已裁决：保留本条，归档 ${otherIds.join('、')}`,
    }
    await this.repository.save(next)
    await this.repository.journal({
      at: nowIso(),
      op: 'conflict',
      id,
      before: summarize(before),
      after: summarize(next),
      reason: reason ?? `冲突处理策略：${strategy}`,
      related: otherIds,
    })
    await this.refreshAfterWrite()
    return { id, archived }
  }

  async rebuildIndex(): Promise<RebuildIndexResponse> {
    this.requireIndex()
    const rebuilt = await this.rebuildIndexInternal('用户手动触发索引重建')
    await this.recheckDiagnostics()
    return rebuilt
  }

  async syncIndex(): Promise<SyncIndexResponse> {
    const { root, index, layout } = this.requireIndex()
    const result = await syncIndex(root, index)
    this.index = result.index
    await persistIndex(layout, result.index)
    await this.recheckDiagnostics()
    if (result.added.length > 0 || result.updated.length > 0 || result.removed.length > 0) {
      await writeIndexNotes(root, result.index)
      await journalIndexEvent(layout, {
        at: nowIso(),
        op: 'index-sync',
        id: '*',
        reason: '检测到 Markdown 在插件之外被修改，已增量同步索引',
        after: `新增 ${String(result.added.length)}，更新 ${String(result.updated.length)}，移除 ${String(result.removed.length)}`,
      })
    }
    return {
      added: result.added,
      updated: result.updated,
      removed: result.removed,
      unchanged: result.unchanged,
      duplicates: result.duplicates,
    }
  }

  private async refreshAfterWrite(): Promise<void> {
    const { root, index, layout } = this.requireIndex()
    const result = await syncIndex(root, index)
    this.index = result.index
    await persistIndex(layout, result.index)
    await this.recheckDiagnostics()
    if (result.added.length > 0 || result.updated.length > 0 || result.removed.length > 0) {
      await writeIndexNotes(root, result.index)
    }
  }

  /* --------------------------------------------------------- recall & turns */

  /**
   * Standing facts for the system prompt.
   *
   * Presentation options come from settings, so a person can turn the semantic
   * layout, the freshness annotations or the quality filter off one at a time and
   * compare — without a rebuild. `now` is left to the caller's clock in production
   * and injected by tests.
   */
  standing(options: { now?: Date; visibilities?: string[]; project?: string } = {}): ReturnType<typeof standingFacts> {
    const { index } = this.requireIndex()
    return standingFacts(index, {
      budgetTokens: this.settings.standingBudgetTokens,
      maxItems: this.settings.standingMaxItems,
      language: this.settings.language,
      grouped: this.settings.standingSemanticGroups !== false,
      timeHints: this.settings.standingTimeHints !== false,
      qualityGate: this.settings.standingQualityGate !== false,
      ...(this.settings.standingCurrentWindowDays === undefined
        ? {}
        : { currentWindowDays: this.settings.standingCurrentWindowDays }),
      // Callers that omit it are vault-browsing surfaces (management UI), which
      // legitimately see everything. Model-facing paths always pass it.
      ...(options.visibilities === undefined ? {} : { visibilities: options.visibilities }),
      ...(options.project === undefined || options.project.trim().length === 0 ? {} : { project: options.project }),
      ...(options.now === undefined ? {} : { now: options.now }),
    })
  }

  /** Query-relevant recall for the current task. */
  /**
   * Retrieval over the memory index, in one of two explicit modes.
   *
   * `explicit` (default) is the documented recall contract: when nothing active
   * matches, retired entries may be returned **flagged as history** so a person or
   * an explicit tool call can still find them.
   *
   * `injection` is what an automatic path (per-step recall) must use: retired
   * entries must never be spliced into the model's input, not even as a labelled
   * fallback. Both modes share this single status decision instead of each caller
   * re-deriving it.
   */
  /**
   * Retrieval for **automatic injection**, additionally verified against disk.
   *
   * The index is derived data and can lag the Markdown (an edit made while DSH was
   * running, a half-applied repair). Before a memory enters the model's input, its
   * file is re-read and compared with the indexed checksum. A candidate that does
   * not match is dropped rather than injected: refusing to inject something we
   * cannot confirm is the safe side of the contract "Markdown is authoritative".
   */
  async recallForInjection(query: string, visibilities?: string[], project?: string): Promise<ReturnType<typeof renderHits>> {
    const result = this.recall(query, {
      mode: 'injection',
      ...(visibilities === undefined ? {} : { visibilities }),
      ...(project === undefined || project.trim().length === 0 ? {} : { project }),
    })
    if (result.hits.length === 0 || this.index === null || this.root === null) {
      const empty = renderHits([], { query, budgetTokens: this.settings.recallBudgetTokens, maxItems: this.settings.recallMaxItems }, CURRENT_PURPOSE)
      this.buildTrace(result.plan, 'injection', [], 0)
      return empty
    }
    const fresh: typeof result.hits = []
    for (const hit of result.hits) {
      const record = this.index.records.get(hit.record.id)
      if (record === undefined) continue
      let onDisk: string | null = null
      try {
        onDisk = await readTextIfExists(resolve(this.root, record.path))
      } catch (error) {
        this.deps.logger?.warn('dsh-longterm-memory: candidate unreadable, skipped: %o', error)
        continue
      }
      if (onDisk === null) {
        this.deps.logger?.warn('dsh-longterm-memory: candidate file missing on disk, skipped: %s', record.path)
        this.markDesynced(hit.record.id, 'missing-file')
        continue
      }
      if (checksum(onDisk) !== record.checksum) {
        this.deps.logger?.warn('dsh-longterm-memory: candidate out of sync with disk, skipped: %s', record.path)
        this.markDesynced(hit.record.id, 'checksum-mismatch')
        continue
      }
      this.clearDesynced(hit.record.id)
      fresh.push(hit)
    }
    const verified =
      fresh.length === result.hits.length
        ? renderHits(result.hits, { query, budgetTokens: this.settings.recallBudgetTokens, maxItems: this.settings.recallMaxItems }, CURRENT_PURPOSE)
        : renderHits(fresh, { query, budgetTokens: this.settings.recallBudgetTokens, maxItems: this.settings.recallMaxItems }, CURRENT_PURPOSE)
    // The trace is written only for a request that actually reached retrieval and
    // survived the checksum check, so `includedIds` here is what the model saw.
    this.buildTrace(
      result.plan,
      'injection',
      verified.includedIds,
      verified.usedTokens || estimateTokens(verified.text),
    )
    return verified
  }
  /**
   * Record what one automatic injection actually put in front of the model.
   *
   * This journal stores only ids, a bounded reason, token count, project and a
   * hashed session handle. The user's prompt and assistant reply never enter it.
   */
  async recordRecallAudit(input: {
    sessionId: string
    mode: 'standing' | 'recall'
    includedIds: readonly string[]
    usedTokens: number
    project?: string
    reasons?: readonly string[]
  }): Promise<void> {
    if (this.layout === null || input.includedIds.length === 0) return
    const entry: RecallAuditEntry = {
      at: nowIso(),
      sessionId: createHash('sha256').update(input.sessionId).digest('hex').slice(0, 16),
      ...(input.project === undefined ? {} : { project: input.project }),
      mode: input.mode,
      memoryIds: [...new Set(input.includedIds)].slice(0, 24),
      memories: [...new Set(input.includedIds)].slice(0, 24).map((id) => {
        const record = this.index?.records.get(id)
        return {
          id,
          title: record?.title ?? '（记忆已删除）',
          type: record?.type ?? 'unknown',
          status: record?.status ?? 'missing',
          present: record !== undefined,
        }
      }),
      reasons: [...new Set(input.reasons ?? [])].slice(0, 8),
      usedTokens: Math.max(0, Math.round(input.usedTokens)),
    }
    try {
      await appendFile(this.layout.recallJournal, JSON.stringify(entry) + '\n', 'utf8')
      await this.trimRecallAudit()
    } catch (error) {
      // Audit writes are best-effort, but a persistent failure must remain visible.
      this.deps.logger?.warn('dsh-longterm-memory: recall audit write failed: %o', error)
    }
  }

  private async trimRecallAudit(): Promise<void> {
    if (this.layout === null) return
    const raw = await readTextIfExists(this.layout.recallJournal)
    if (raw === null) return
    const lines = raw.split('\n').filter((line) => line.trim().length > 0)
    if (lines.length <= RECALL_AUDIT_LIMIT) return
    const kept = lines.slice(-RECALL_AUDIT_LIMIT).join('\n')
    await writeFileAtomic(this.layout.recallJournal, kept + '\n')
  }

  async recentRecallAudit(limit = 8): Promise<RecallAuditEntry[]> {
    if (this.layout === null) return []
    const raw = await readTextIfExists(this.layout.recallJournal)
    if (raw === null) return []
    const entries: RecallAuditEntry[] = []
    for (const line of raw.split('\n')) {
      if (line.trim().length === 0) continue
      try {
        const row = JSON.parse(line) as Record<string, unknown>
        if (typeof row['at'] !== 'string' || typeof row['sessionId'] !== 'string') continue
        const mode = row['mode'] === 'standing' || row['mode'] === 'recall' ? row['mode'] : null
        if (mode === null || !Array.isArray(row['memoryIds'])) continue
        const memoryIds = row['memoryIds'].filter((id): id is string => typeof id === 'string')
        const memories: RecallAuditMemory[] = Array.isArray(row['memories'])
          ? row['memories'].flatMap((entry) => {
            if (entry === null || typeof entry !== 'object') return []
            const value = entry as Record<string, unknown>
            if (typeof value['id'] !== 'string') return []
            return [{
              id: value['id'],
              title: typeof value['title'] === 'string' ? value['title'] : value['id'],
              type: typeof value['type'] === 'string' ? value['type'] : 'unknown',
              status: typeof value['status'] === 'string' ? value['status'] : 'missing',
              present: value['present'] !== false,
            }]
          })
          : []
        entries.push({
          at: row['at'],
          sessionId: row['sessionId'],
          ...(typeof row['project'] === 'string' && row['project'].length > 0 ? { project: row['project'] } : {}),
          mode,
          memoryIds,
          ...(memories.length === 0 ? {} : { memories }),
          reasons: Array.isArray(row['reasons']) ? row['reasons'].filter((reason): reason is string => typeof reason === 'string') : [],
          usedTokens: typeof row['usedTokens'] === 'number' ? row['usedTokens'] : 0,
        })
      } catch {
        // One malformed line must not take down the overview.
      }
    }
    return entries.slice(-Math.max(1, Math.min(50, limit))).reverse()
  }

  recall(
    query: string,
    options: {
      mode?: 'explicit' | 'injection'
      visibilities?: string[]
      project?: string
      strategy?: RecallStrategy
    } = {},
  ): ReturnType<typeof retrieveForTask> {

    const { index } = this.requireIndex()
    const mode = options.mode ?? 'explicit'
    return retrieveForTask(index, {
      query,
      strategy: options.strategy ?? this.settings.recallStrategy ?? 'hybrid',
      budgetTokens: this.settings.recallBudgetTokens,
      maxItems: this.settings.recallMaxItems,
      includeNonCurrent: mode === 'explicit',
      // P0 (0.5.0): the relevance floor exists in the retrieval layer but was
      // never switched on here, so automatic injection could take a memory that
      // matched on a single CJK character. Injection always asks for it; an
      // explicit search keeps the looser semantics a human browsing expects.
      requireRelevance: mode === 'injection',
      ...(options.visibilities === undefined ? {} : { visibilities: options.visibilities }),
      ...(options.project === undefined || options.project.trim().length === 0 ? {} : { filters: { project: options.project } }),
    })
  }

  previewRecall(
    query: string,
    limit?: number,
    optionsForPreview: {
      mode?: 'explicit' | 'injection'
      project?: string
      strategy?: RecallStrategy
    } = {},
  ): { text: string; usedTokens: number; includedIds: string[]; omitted: number; trace: RecallTrace } {
    const { index } = this.requireIndex()
    const mode = optionsForPreview.mode ?? 'injection'
    const strategy = optionsForPreview.strategy ?? this.settings.recallStrategy ?? 'hybrid'
    const result = retrieveForTask(index, {
      query,
      strategy,
      budgetTokens: this.settings.recallBudgetTokens,
      maxItems: limit ?? this.settings.recallMaxItems,
      // The preview exists to show what automatic injection would do, so it uses
      // the injection semantics: active-only, no history fallback.
      includeNonCurrent: mode === 'explicit',
      // The preview claims to show what automatic injection would do, so it has
      // to apply the same relevance floor; otherwise the page promises memories
      // the model would never actually see.
      requireRelevance: mode === 'injection',
      ...(optionsForPreview.project === undefined || optionsForPreview.project.trim().length === 0
        ? {}
        : { filters: { project: optionsForPreview.project } }),
    })
    const usedTokens = result.usedTokens || estimateTokens(result.text)
    const trace = this.buildTrace(result.plan, 'preview', result.includedIds, usedTokens)
    return { text: result.text, usedTokens, includedIds: result.includedIds, omitted: result.omitted, trace }
  }

  /**
   * Build and store one trace.
   *
   * A trace is only created for a request that actually ran retrieval. Owner Gate
   * denials never reach here, so a denied session cannot learn memory ids from the
   * trace buffer.
   */
  private buildTrace(
    plan: RecallPlan | undefined,
    mode: RecallTraceMode,
    includedIds: readonly string[],
    usedTokens: number,
  ): RecallTrace {
    const trace = toRecallTrace(
      plan ?? { strategy: 'legacy', candidates: [], seeds: [], sources: [], omitted: 0, elapsedMs: 0 },
      {
        mode,
        includedIds,
        usedTokens,
        budgetTokens: this.settings.recallBudgetTokens,
        id: randomUUID(),
        // Titles are read from the index for ids the plan already returned, so
        // this cannot widen what the caller may see.
        titleOf: (id) => this.index?.records.get(id)?.title,
      },
    )
    this.recallTraces.push(trace)
    if (this.recallTraces.length > RECALL_TRACE_LIMIT) {
      this.recallTraces.splice(0, this.recallTraces.length - RECALL_TRACE_LIMIT)
    }
    return trace
  }

  /** Recent traces, newest first. Process-local; cleared on restart. */
  recentRecallTraces(limit = 8): RecallTrace[] {
    const take = Math.max(1, Math.min(RECALL_TRACE_LIMIT, Math.trunc(limit)))
    return this.recallTraces.slice(-take).reverse()
  }

  /**
   * Review-queue persistence (design WP-2 场景 B / M-02 / M-10).
   *
   * Candidates used to live only in memory, so a QQ-originated candidate vanished
   * on Host restart before the user could review it — the PC Inbox would show
   * nothing even though the conversation happened. Markdown remains the sole
   * source of truth for *memories*; this file is only the pre-memory review
   * queue, so it is derived data and is rebuildable/losable without corrupting
   * the vault. An unreadable or invalid value falls back conservatively:
   * never to `shared`, never to an invented channel.
   */
  private async loadCandidates(): Promise<void> {
    if (this.layout === null) return
    const raw = await readTextIfExists(this.layout.candidates)
    if (raw === null) return
    try {
      const parsed = JSON.parse(raw) as unknown
      const rows = parsed !== null && typeof parsed === 'object'
        && Array.isArray((parsed as Record<string, unknown>)['candidates'])
        ? (parsed as Record<string, unknown>)['candidates'] as unknown[] : []
      const restored: MemoryCandidate[] = []
      const seen = new Set<string>()
      for (const row of rows) {
        if (row === null || typeof row !== 'object') continue
        const c = row as Record<string, unknown>
        if (typeof c['id'] !== 'string' || typeof c['title'] !== 'string'
          || typeof c['summary'] !== 'string' || typeof c['type'] !== 'string'
          || !Array.isArray(c['sourceSessions']) || c['decision'] === undefined) continue
        if (seen.has(c['id'])) continue
        seen.add(c['id'])
        // A queued candidate has NOT been reviewed, so `shared` is never a
        // legitimate persisted value for it: only confirm() may widen a memory.
        // Treat shared/unknown/missing as the restrictive default rather than
        // trusting a possibly hand-edited or tampered queue file.
        // Only a channel-private value is a legitimate persisted scope for a
        // queued candidate: `shared` still requires an explicit confirm().
        const visibility: MemoryVisibility =
          c['visibility'] === 'qq-private' || c['visibility'] === 'wechat-private'
            ? c['visibility']
            : DEFAULT_VISIBILITY
        const sourceChannels = Array.isArray(c['sourceChannels'])
          ? (c['sourceChannels'] as unknown[]).filter(isMemoryChannel)
          : []
        const project = typeof c['project'] === 'string' ? c['project'].trim().slice(0, 200) : ''
        restored.push({
          ...(c as unknown as MemoryCandidate),
          visibility,
          sourceChannels: [...new Set(sourceChannels)],
          ...(project.length === 0 ? {} : { project }),
        })
      }
      this.candidates = restored
    } catch (error) {
      this.deps.logger?.warn('dsh-longterm-memory: review queue unreadable, starting empty: %o', error)
    }
  }

  private async persistCandidates(): Promise<void> {
    if (this.layout === null) return
    try {
      await writeFileAtomic(
        this.layout.candidates,
        `${JSON.stringify({ schemaVersion: 1, candidates: this.candidates }, null, 2)}\n`,
      )
    } catch (error) {
      // A failed queue write must not destroy an already-committed memory.
      this.deps.logger?.warn('dsh-longterm-memory: review queue write failed: %o', error)
    }
  }

  listCandidates(): MemoryCandidate[] {
    return [...this.candidates]
  }

  addCandidate(input: {
    type: MemoryType
    title: string
    summary: string
    tags?: string[]
    confidence?: Confidence
    importance?: number
    evidence?: string
    sourceSessions?: string[]
    project?: string
    reason?: string
  }): { id: string } {
    this.requireIndex()
    if (!(MEMORY_TYPES as readonly string[]).includes(input.type)) {
      throw new ServiceError(ERROR_CODES.invalid, `未知类别：${String(input.type)}`)
    }
    const confidence: Confidence = input.confidence ?? 'medium'
    if (!(CONFIDENCE_LEVELS as readonly string[]).includes(confidence)) {
      throw new ServiceError(ERROR_CODES.invalid, `未知置信度：${String(confidence)}`)
    }
    const candidate: MemoryCandidate = {
      id: newMemoryId(),
      type: input.type,
      title: input.title.slice(0, 200),
      summary: input.summary.slice(0, 4000),
      tags: input.tags ?? [TYPE_DESCRIPTORS[input.type].defaultTag],
      confidence,
      importance: clamp(input.importance ?? 50, 0, 100),
      sourceSessions: input.sourceSessions ?? [],
      evidence: input.evidence ?? '由用户在管理页面手动添加',
      ...(input.project === undefined || input.project.trim().length === 0
        ? {}
        : { project: input.project.trim().slice(0, 200) }),
      createdAt: nowIso(),
      reason: input.reason ?? '手动添加的候选记忆',
      relatedIds: [],
      decision: { action: 'inbox', rationale: '等待用户确认' },
      visibility: DEFAULT_VISIBILITY,
      sourceChannels: ['desktop'],
    }
    this.candidates.push(candidate)
    // Keep the synchronous API used by existing callers; the queue write is
    // serialised by writeFileAtomic and is awaited by the next review action.
    void this.persistCandidates()
    return { id: candidate.id }
  }

  /**
   * Process one completed turn: extract, compare, and apply only what is safe.
   *
   * Two extractors feed this pipeline:
   *
   * - the deterministic rule extractor, which always runs (free, local, offline);
   * - the optional model extractor, whose answer is treated as untrusted input
   *   and passes through the same secret/sensitivity/grounding policy.
   *
   * The model can only *add* candidates. Any model failure leaves the rule result
   * untouched, so a broken or unavailable model degrades the feature rather than
   * losing the turn.
   */
  async processTurn(input: TurnInput): Promise<TurnProcessingResult> {
    const { index } = this.requireIndex()
    if (this.repository === null) throw new ServiceError(ERROR_CODES.internal, '仓库不可用。')

    // Idempotency: one (session, turn) pair is processed once. A retried event, a
    // duplicated listener call, or a replayed log tail therefore cannot create a
    // second copy of the same memory.
    const turnKey = `${input.sessionId ?? 'unknown'}#${String(input.turn ?? '?')}#${checksum(`${input.userText}\u0000${input.assistantText ?? ''}`)}`
    if (this.handledTurns.has(turnKey)) {
      return { candidates: [], applied: [], refused: [], pending: [], skippedAsDuplicate: true }
    }
    this.handledTurns.add(turnKey)
    if (this.handledTurns.size > MAX_HANDLED_TURNS) {
      const oldest = this.handledTurns.values().next()
      if (!oldest.done) this.handledTurns.delete(oldest.value)
    }

    const options = {
      redactSecrets: this.settings.redactSecrets,
      sensitiveNeedsConfirmation: this.settings.sensitiveNeedsConfirmation,
      maxCandidates: this.settings.maxCandidatesPerTurn,
    }
    const outcome = extractFromTurn(input, options)
    const refused = [...outcome.refused]
    let modelNote: string | undefined

    if (this.settings.enableLlmExtraction && this.deps.llmAdapter !== undefined) {
      const adapter = this.deps.llmAdapter
      if (!adapter.available) {
        modelNote = `模型辅助提取不可用：${adapter.reason ?? '未提供原因'}`
      } else {
        try {
          const answer = await adapter.complete(
            {
              userText: input.userText,
              assistantText: input.assistantText ?? '',
              existing: [...index.records.values()].slice(0, LLM_LIMITS.maxExisting).map((record) => ({
                id: record.id,
                type: record.type,
                title: record.title,
                preview: record.preview.slice(0, 160),
              })),
              maxCandidates: this.settings.maxCandidatesPerTurn,
            },
            new AbortController().signal,
          )
          const parsed = parseModelAnswer(answer.text)
          if (parsed.ok) {
            const mapped = candidatesFromModel(parsed.candidates, input, options)
            for (const refusal of mapped.refused) refused.push({ reason: refusal.reason, excerpt: refusal.title })
            // The model looked at the whole turn and produced structured
            // metadata, so its version wins for a subject both extractors found.
            // Rule candidates that add a subject the model missed are kept.
            const merged: MemoryCandidate[] = []
            for (const candidate of mapped.candidates) {
              if (!merged.some((existing) => sameCandidateSubject(existing, candidate))) merged.push(candidate)
            }
            for (const candidate of outcome.candidates) {
              if (!merged.some((existing) => sameCandidateSubject(existing, candidate))) merged.push(candidate)
            }
            // A model candidate replaces its rule twin, so the merged list can be
            // longer than the rule list: cap it to the configured limit.
            outcome.candidates = merged.slice(0, this.settings.maxCandidatesPerTurn)
            modelNote = `模型辅助提取：采纳 ${String(mapped.candidates.length)} 条，结构不合格 ${String(parsed.dropped)} 条；路由 ${answer.provider}/${answer.model}`
          } else {
            modelNote = `模型辅助提取已跳过：${parsed.reason}`
          }
        } catch (error) {
          modelNote = `模型辅助提取失败，已回退到规则提取：${describeError(error)}`
        }
      }
      this.lastModelNote = modelNote
    }

    const existing = viewsFromIndex(index)
    const applied: { id: string; action: string }[] = []
    const pending: MemoryCandidate[] = []

    for (const candidate of outcome.candidates) {
      // Provenance comes from the Owner Gate's decision, never from cwd/preset
      // and never from the model. Accumulate, never replace (design §二.3, §六).
      if (input.sourceChannel !== undefined) {
        candidate.sourceChannels = [
          ...new Set([...(candidate.sourceChannels ?? []), input.sourceChannel]),
        ]
      }
      // Project scope comes from the session context, never from a model guess.
      // An unknown project stays global rather than inheriting a guessed value.
      if (
        candidate.project === undefined
        && isProjectScopedType(candidate.type)
        && input.project !== undefined
        && input.project.trim().length > 0
      ) {
        candidate.project = input.project.trim().slice(0, 200)
      }
      // Skip a candidate already waiting for the user, so repeated turns on the
      // same subject do not pile up duplicate Inbox entries.
      if (this.candidates.some((waiting) => sameCandidateSubject(waiting, candidate))) continue
      const comparison = compareCandidate(candidate, existing)
      candidate.decision = comparison.decision

      // QQ 联动策略：识别为 QQ 通道的会话，写入方式可能是「只进收件箱」。
      // 这里在**应用之前**改道，所以候选记忆仍然完整经过既有的提取、敏感信息
      // 与冲突判定流程，只是不会被直接写成 active 长期记忆。
      if (input.forceInbox === true) {
        // A chat-originated candidate is <channel>-private until a human
        // explicitly widens it during review; nothing here can produce `shared`.
        candidate.visibility =
          input.sourceChannel === 'qq'
            ? 'qq-private'
            : input.sourceChannel === 'wechat'
              ? 'wechat-private'
              : (isMemoryVisibility(candidate.visibility) ? candidate.visibility : DEFAULT_VISIBILITY)
        candidate.decision = { action: 'inbox', rationale: '来源通道按策略只写入收件箱，等待人工确认' }
        pending.push(candidate)
        this.candidates.push(candidate)
        continue
      }

      if (!mayAutoApply(candidate)) {
        candidate.decision = { action: 'inbox', rationale: `${comparison.decision.action === 'create' ? '新信息' : comparison.decision.action}，置信度不足或需要人工判断` }
        pending.push(candidate)
        this.candidates.push(candidate)
        continue
      }

      if (candidate.decision.action === 'create') {
        const memory = this.memoryFromCandidate(candidate, 'active')
        memory.relatedAuto = suggestAutoLinks(memory, index)
        await this.repository.save(memory)
        await this.repository.journal({
          at: nowIso(),
          op: 'create',
          id: memory.id,
          after: summarize(memory),
          reason: `自动提取（${candidate.reason}）`,
          ...(input.sessionId === undefined ? {} : { source: input.sessionId }),
        })
        applied.push({ id: memory.id, action: 'create' })
      } else if (candidate.decision.action === 'update') {
        const targetId = candidate.decision.targetId
        const loaded = await this.repository.load(targetId)
        if (loaded === null) {
          pending.push(candidate)
          this.candidates.push(candidate)
          continue
        }
        const before = loaded.memory
        const next: Memory = {
          ...before,
          summary: `${before.summary}\n\n${candidate.summary}`.trim(),
          sourceSessions: [...new Set([...before.sourceSessions, ...candidate.sourceSessions])],
          evidence: `${before.evidence}\n\n${candidate.evidence}`.trim(),
          tags: [...new Set([...before.tags, ...candidate.tags])],
          updatedAt: nowIso(),
        }
        if ((next.relatedAuto?.length ?? 0) > 0) next.relatedAuto = suggestAutoLinks(next, index)
        await this.repository.save(next)
        await this.repository.journal({
          at: nowIso(),
          op: 'update',
          id: before.id,
          before: summarize(before),
          after: summarize(next),
          reason: `自动补充（${candidate.decision.rationale}）`,
          ...(input.sessionId === undefined ? {} : { source: input.sessionId }),
        })
        applied.push({ id: before.id, action: 'update' })
      }
    }

    if (applied.length > 0) await this.refreshAfterWrite()
    await this.persistCandidates()
    return {
      candidates: outcome.candidates,
      applied,
      refused,
      pending,
      ...(modelNote === undefined ? {} : { modelNote }),
    }
  }

  /** What the last model-assisted extraction pass did, or undefined when it did not run. */
  getLastModelNote(): string | undefined {
    return this.lastModelNote
  }

  /**
   * Record the exact system-prompt section descriptor that was registered.
   *
   * Holding the descriptor lets the management page invoke the same text
   * callback the prompt pipeline invokes, which is the only way to show the
   * plugin's real prompt contribution without a model call.
   */
  setStandingSectionProbe(probe: { name: string; order: number; text: () => string }): void {
    this.standingProbe = probe
  }

  /**
   * Invoke the registered system-prompt section's own text callback.
   *
   * Returns the exact string the plugin contributes to the system prompt, plus a
   * breakdown so the page can show why each memory is there.
   */
  previewStandingSection(): {
    registered: boolean
    name: string | null
    order: number | null
    text: string
    usedTokens: number
    includedIds: string[]
    omitted: number
    groups?: { key: string; heading: string; ids: string[] }[]
    excluded?: { id: string; title: string; reason: string }[]
    dedupedIds?: string[]
    error: string | null
  } {
    if (this.standingProbe === undefined) {
      return {
        registered: false,
        name: null,
        order: null,
        text: '',
        usedTokens: 0,
        includedIds: [],
        omitted: 0,
        error: '系统提示词分区未注册（可能被配置关闭，或宿主未提供 ctx.systemPrompt）',
      }
    }
    try {
      const text = this.standingProbe.text()
      const standing = this.isReady()
        ? this.standing()
        : { usedTokens: 0, includedIds: [] as string[], omitted: 0, groups: [], excluded: [], dedupedIds: [] }
      return {
        registered: true,
        name: this.standingProbe.name,
        order: this.standingProbe.order,
        text,
        usedTokens: standing.usedTokens,
        includedIds: standing.includedIds,
        omitted: standing.omitted,
        groups: (standing.groups ?? []).map((group) => ({
          key: group.key,
          heading: group.heading,
          ids: group.ids,
        })),
        excluded: standing.excluded ?? [],
        dedupedIds: standing.dedupedIds ?? [],
        error: null,
      }
    } catch (error) {
      return {
        registered: true,
        name: this.standingProbe.name,
        order: this.standingProbe.order,
        text: '',
        usedTokens: 0,
        includedIds: [],
        omitted: 0,
        error: describeError(error),
      }
    }
  }

  /**
   * Promote a stored candidate into a memory note.
   *
   * The note starts as `pending`: by definition a candidate is something the
   * plugin has not been authorised to treat as fact yet, so the user confirms it
   * (or edits it) before it can be recalled.
   */
  async materializeCandidate(
    candidateId: string,
    visibility?: MemoryVisibility,
  ): Promise<{ id: string }> {
    const candidate = this.candidates.find((entry) => entry.id === candidateId)
    if (candidate === undefined) throw new ServiceError(ERROR_CODES.notFound, `未找到候选记忆 ${candidateId}。`)
    if (this.repository === null) throw new ServiceError(ERROR_CODES.internal, '仓库不可用。')
    const scope = visibility ?? (isMemoryVisibility(candidate.visibility) ? candidate.visibility : DEFAULT_VISIBILITY)
    const memory = this.memoryFromCandidate(candidate, 'pending', scope)
    await this.repository.save(memory)
    await this.repository.journal({
      at: nowIso(),
      op: 'create',
      id: memory.id,
      after: summarize(memory),
      reason: `候选记忆已确认（${candidate.reason}）`,
    })
    this.candidates = this.candidates.filter((entry) => entry.id !== candidateId)
    await this.refreshAfterWrite()
    await this.persistCandidates()
    return { id: memory.id }
  }

  private memoryFromCandidate(
    candidate: MemoryCandidate,
    status: MemoryStatus,
    visibility: MemoryVisibility = DEFAULT_VISIBILITY,
  ): Memory {
    return {
      id: candidate.id,
      type: candidate.type,
      status,
      createdAt: candidate.createdAt,
      updatedAt: nowIso(),
      title: candidate.title,
      tags: candidate.tags,
      confidence: candidate.confidence,
      importance: candidate.importance,
      pinned: false,
      sourceSessions: candidate.sourceSessions,
      sourceChannels: [...(candidate.sourceChannels ?? [])],
      // Confirming a candidate says "this is true", not "publish this". The
      // caller may widen it; the default must not.
      visibility,
      supersedes: [],
      conflictsWith: [],
      aliases: [],
      evidence: candidate.evidence,
      ...(candidate.project === undefined ? {} : { project: candidate.project }),
      schemaVersion: 1,
      summary: candidate.summary,
      sections: [],
      related: [],
      relatedAuto: [],
    }
  }

  /* ------------------------------------------------------------ misc reads */

  /**
   * Reveal the vault in the OS file manager.
   *
   * Implemented directly with `child_process.execFile` because the official
   * helper (`@deepseek-ai/dsh-native-command`) is not guaranteed reachable from
   * a third-party plugin's module scope. Failure is reported, never hidden.
   */
  async openVault(target?: string): Promise<{ opened: boolean; detail: string }> {
    if (this.root === null) {
      return { opened: false, detail: '仓库尚未初始化，没有可打开的路径。' }
    }
    const path = target !== undefined && target.length > 0 ? resolve(this.root, target) : this.root
    if (!(await pathExists(path))) {
      return { opened: false, detail: `路径不存在：${path}` }
    }
    const command = process.platform === 'win32' ? 'explorer.exe' : process.platform === 'darwin' ? 'open' : 'xdg-open'
    return await new Promise((resolvePromise) => {
      let settled = false
      const finish = (opened: boolean, detail: string): void => {
        if (settled) return
        settled = true
        resolvePromise({ opened, detail })
      }
      try {
        const child = execFile(command, [path], { windowsHide: false }, (error) => {
          if (error !== null && error !== undefined) {
            // explorer.exe frequently exits non-zero even on success, so a
            // non-zero code alone is not reported as a failure.
            finish(true, `已请求系统打开：${path}（${command} 退出码非零，这在 Windows 上属常见情况）`)
            return
          }
          finish(true, `已请求系统打开：${path}`)
        })
        child.on('error', (error: Error) => {
          finish(false, `无法调用系统文件管理器（${command}）：${error.message}`)
        })
        setTimeout(() => { finish(true, `已请求系统打开：${path}`) }, 4000)
      } catch (error) {
        finish(false, `无法调用系统文件管理器（${command}）：${describeError(error)}`)
      }
    })
  }

  /** Verify the vault on demand and report the steps, for the settings panel. */
  async verify(): Promise<{ ok: boolean; steps: string[]; failures: string[] }> {
    if (this.layout === null) return { ok: false, steps: [], failures: ['仓库尚未初始化'] }
    return verifyVault(this.layout)
  }

  /** Persist an explicit index file; used by tests and the pack script. */
  async writeIndexFile(index: MemoryIndex): Promise<void> {
    if (this.layout === null) throw new ServiceError(ERROR_CODES.notInitialized, '仓库尚未初始化。')
    await persistIndex(this.layout, index)
  }

  /** Persist an empty index, used to prove rebuild-from-Markdown in tests. */
  async resetIndexFile(): Promise<void> {
    if (this.layout === null || this.root === null) throw new ServiceError(ERROR_CODES.notInitialized, '仓库尚未初始化。')
    const empty = emptyIndex(this.root)
    empty.directorySignature = '00000000'
    empty.discoveredFileCount = 0
    await persistIndex(this.layout, empty)
  }
}

/* ------------------------------------------------------------------ helpers */

function queryIndexCompat(
  index: MemoryIndex,
  text: string | undefined,
  filters: QueryFilters,
  limit: number | undefined,
): SearchHit[] {
  return queryIndex(index, {
    ...(text === undefined || text.length === 0 ? {} : { text }),
    filters,
    ...(limit === undefined ? {} : { limit }),
  })
}

const BOOLEAN_SETTINGS = [
  'enableTools', 'enablePromptSection', 'enablePerStepRecall', 'enableAutoExtraction',
  'enableLlmExtraction', 'redactSecrets', 'sensitiveNeedsConfirmation',
  // Typed so a stray `"no"` cannot be read as "on" by the prompt builder, which
  // tests `!== false`.
  'enableStickerAutoCollect',
  // Fail-closed by default; a stray "yes" must not open the gate.
  'trustLocalSessions',
] as const

const NUMERIC_SETTINGS = [
  'standingBudgetTokens', 'standingMaxItems', 'recallBudgetTokens', 'recallMaxItems', 'maxCandidatesPerTurn',
] as const

/**
 * Validate a settings patch at runtime, before anything is persisted or a vault is
 * switched. Unknown keys keep their previous behaviour (ignored); known keys must
 * have the right type, otherwise a bad request could silently poison settings.
 */
export function validateSettingsPatch(patch: Partial<PluginSettings>): void {
  if (patch === null || typeof patch !== 'object') throw new ServiceError(ERROR_CODES.invalid, '设置必须是对象。')
  for (const key of BOOLEAN_SETTINGS) {
    const value = (patch as Record<string, unknown>)[key]
    if (value !== undefined && typeof value !== 'boolean') {
      throw new ServiceError(ERROR_CODES.invalid, `设置 ${key} 必须是布尔值。`)
    }
  }
  for (const key of NUMERIC_SETTINGS) {
    const value = (patch as Record<string, unknown>)[key]
    if (value !== undefined && (typeof value !== 'number' || !Number.isFinite(value))) {
      throw new ServiceError(ERROR_CODES.invalid, `设置 ${key} 必须是数字。`)
    }
    if (value !== undefined && (value as number) < 0) {
      throw new ServiceError(ERROR_CODES.invalid, `设置 ${key} 不能为负数。`)
    }
  }
  const language = (patch as Record<string, unknown>)['language']
  if (language !== undefined && language !== 'zh' && language !== 'en') {
    throw new ServiceError(ERROR_CODES.invalid, `不支持的语言：${String(language)}`)
  }
  const vaultPath = (patch as Record<string, unknown>)['vaultPath']
  if (vaultPath !== undefined && vaultPath !== null && typeof vaultPath !== 'string') {
    throw new ServiceError(ERROR_CODES.invalid, 'vaultPath 必须是字符串或 null。')
  }
  const qqLinkage = (patch as Record<string, unknown>)['qqLinkage']
  if (qqLinkage !== undefined) validateQqLinkagePatch(qqLinkage as QqLinkagePatch)
}

/**
 * QQ 联动配置的边界校验。
 *
 * 标记列表只校验「是字符串数组」，具体清洗交给
 * {@link normalizeQqLinkage}（去空、去重、限长），这样即使配置来自手写的
 * `cordis.patch.yml`，也不会把脏值写进设置。
 */
export function validateQqLinkagePatch(patch: QqLinkagePatch | unknown): void {
  if (patch === null || typeof patch !== 'object' || Array.isArray(patch)) {
    throw new ServiceError(ERROR_CODES.invalid, 'QQ 联动配置必须是对象。')
  }
  const record = patch as Record<string, unknown>
  const mode = record['mode']
  if (mode !== undefined && !(QQ_LINKAGE_MODES as readonly string[]).includes(mode as string)) {
    throw new ServiceError(ERROR_CODES.invalid, `未知的 QqLinkage 模式：${String(mode)}`)
  }
  const writeMode = record['writeMode']
  if (writeMode !== undefined && !(QQ_WRITE_MODES as readonly string[]).includes(writeMode as string)) {
    throw new ServiceError(ERROR_CODES.invalid, `未知的 QQ 写回模式：${String(writeMode)}`)
  }
  if (record['allowTools'] !== undefined && typeof record['allowTools'] !== 'boolean') {
    throw new ServiceError(ERROR_CODES.invalid, 'QQ 联动的 allowTools 必须是布尔值。')
  }
  for (const key of ['qqMarkers', 'trustedMarkers'] as const) {
    validateMarkersField(record[key], key)
  }
  if (record['wechat'] !== undefined) validateWechatPatch(record['wechat'])
}

/** 单组标记的边界校验：只要求「是对象」且各字段是字符串数组。 */
function validateMarkersField(markers: unknown, label: string): void {
  if (markers === undefined) return
  if (markers === null || typeof markers !== 'object' || Array.isArray(markers)) {
    throw new ServiceError(ERROR_CODES.invalid, `联动的 ${label} 必须是对象。`)
  }
  const markerRecord = markers as Record<string, unknown>
  for (const field of ['origins', 'presets', 'cwds'] as const) {
    const list = markerRecord[field]
    if (list === undefined) continue
    if (!Array.isArray(list) || list.some((entry) => typeof entry !== 'string')) {
      throw new ServiceError(ERROR_CODES.invalid, `联动的 ${label}.${field} 必须是字符串数组。`)
    }
  }
}

/**
 * 微信通道的边界校验。
 *
 * 枚举、布尔、标记与桥接路由都在这里拦下，具体清洗交给
 * {@link normalizeQqLinkage}（去空、去重、限长、丢弃非法的探测路由）。
 */
function validateWechatPatch(input: unknown): void {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    throw new ServiceError(ERROR_CODES.invalid, '微信联动配置必须是对象。')
  }
  const record = input as Record<string, unknown>
  const mode = record['mode']
  if (mode !== undefined && !(CHANNEL_MODES as readonly string[]).includes(mode as string)) {
    throw new ServiceError(ERROR_CODES.invalid, `未知的微信联动模式：${String(mode)}`)
  }
  const writeMode = record['writeMode']
  if (writeMode !== undefined && !(QQ_WRITE_MODES as readonly string[]).includes(writeMode as string)) {
    throw new ServiceError(ERROR_CODES.invalid, `未知的微信写回模式：${String(writeMode)}`)
  }
  if (record['allowTools'] !== undefined && typeof record['allowTools'] !== 'boolean') {
    throw new ServiceError(ERROR_CODES.invalid, '微信联动的 allowTools 必须是布尔值。')
  }
  if (record['trustMarkersAsOwner'] !== undefined && typeof record['trustMarkersAsOwner'] !== 'boolean') {
    throw new ServiceError(ERROR_CODES.invalid, '微信联动的 trustMarkersAsOwner 必须是布尔值。')
  }
  validateMarkersField(record['markers'], 'markers')
  const bridge = record['bridge']
  if (bridge === undefined) return
  if (bridge === null || typeof bridge !== 'object' || Array.isArray(bridge)) {
    throw new ServiceError(ERROR_CODES.invalid, '微信桥接配置必须是对象。')
  }
  const bridgeRecord = bridge as Record<string, unknown>
  for (const key of ['preset', 'packageName', 'entryId', 'statusRoute'] as const) {
    const value = bridgeRecord[key]
    if (value === undefined) continue
    if (typeof value !== 'string') {
      throw new ServiceError(ERROR_CODES.invalid, `微信桥接的 ${key} 必须是字符串。`)
    }
    if (key === 'statusRoute' && value !== '' && (!value.startsWith('/') || value.startsWith('//') || /[\s?#]/.test(value))) {
      throw new ServiceError(ERROR_CODES.invalid, '微信桥接的 statusRoute 必须是同源绝对路径，例如 /wechatbot/status。')
    }
  }
}

/**
 * 逐字段合并联动配置：未提供的字段沿用 `base`，避免一次保存抹掉其它字段。
 *
 * 微信通道单独深合并一层：只改 `wechat.bridge.statusRoute` 时，`mode` 与
 * `markers` 必须保持原样，`bridge` 里的其它字段也不能被抹掉。
 */
export function mergeQqLinkage(base: QqLinkageConfig, override: QqLinkagePatch | undefined): QqLinkageConfig {
  if (override === undefined || override === null) return normalizeQqLinkage(base)
  const wechat = override.wechat
  return normalizeQqLinkage({
    mode: override.mode ?? base.mode,
    writeMode: override.writeMode ?? base.writeMode,
    allowTools: override.allowTools ?? base.allowTools,
    qqMarkers: override.qqMarkers ?? base.qqMarkers,
    trustedMarkers: override.trustedMarkers ?? base.trustedMarkers,
    wechat:
      wechat === undefined
        ? base.wechat
        : {
            ...base.wechat,
            ...wechat,
            bridge: { ...base.wechat.bridge, ...(wechat.bridge ?? {}) },
          },
  })
}

/** 宿主环境事实；优先从模块安装路径推导 Profile，其次读环境变量，绝不猜测。 */
function hostFacts(modulePath: string | undefined): QqHostFacts {
  const env = typeof process === 'undefined' ? {} : process.env
  const read = (name: string): string | null => {
    const value = env[name]
    return typeof value === 'string' && value.length > 0 ? value : null
  }
  const derived = deriveProfileFromModulePath(modulePath)
  return {
    profile: derived?.name ?? read('DSH_PROFILE'),
    profileDir: derived?.dir ?? read('DSH_PROFILE_DIR'),
    profileSource: derived !== null ? 'module-path' : read('DSH_PROFILE') !== null || read('DSH_PROFILE_DIR') !== null ? 'env' : 'unknown',
    dshHome: read('DSH_HOME'),
    platform: typeof process === 'undefined' ? 'unknown' : process.platform,
    nodeVersion: typeof process === 'undefined' ? 'unknown' : process.version,
  }
}

/**
 * 从插件模块的安装路径推导 Profile。
 *
 * 已安装的插件路径形如 `<DSH_HOME>/profiles/<name>/node_modules/dsh-longterm-memory/...`，
 * 这比继承来的 `DSH_PROFILE` 环境变量更可信（命令行用 `--profile` 启动时，环境
 * 变量可能仍是父进程的值）。用 `link:` 开发安装时路径在仓库里，推导会失败，
 * 这时返回 null，由调用方退回环境变量并在报告里标明来源。
 */
function deriveProfileFromModulePath(modulePath: string | undefined): { name: string; dir: string } | null {
  if (modulePath === undefined || modulePath.length === 0) return null
  const match = /^(.*?[\\/]profiles[\\/])([^\\/]+)[\\/]/i.exec(modulePath)
  if (match === null) return null
  const prefix = match[1]
  const name = match[2]
  if (prefix === undefined || name === undefined || name.length === 0) return null
  const dir = `${prefix}${name}`
  return { name, dir }
}
/** Boundary validation for `merge`: the HTTP body is untyped at runtime. */
export function validateMergeRequest(request: MergeRequest): void {
  if (request === null || typeof request !== 'object') throw new ServiceError(ERROR_CODES.invalid, '请求体必须是对象。')
  if (!Array.isArray(request.ids) || request.ids.length < 2) throw new ServiceError(ERROR_CODES.invalid, '合并至少需要两条记忆。')
  for (const id of request.ids) {
    if (typeof id !== 'string' || id.trim().length === 0) throw new ServiceError(ERROR_CODES.invalid, '合并目标是记忆 ID 字符串。')
  }
  if (request.targetId !== undefined && typeof request.targetId !== 'string') {
    throw new ServiceError(ERROR_CODES.invalid, '保留项必须是记忆 ID 字符串。')
  }
  if (request.reason !== undefined && typeof request.reason !== 'string') {
    throw new ServiceError(ERROR_CODES.invalid, '合并原因必须是字符串。')
  }
}
export function validateSaveRequest(request: SaveRequest): void {
  // Runtime shape checks: TypeScript types are erased at the HTTP boundary, and a
  // string passed as `tags` would otherwise be spread into single characters.
  if (request === null || typeof request !== 'object') throw new ServiceError(ERROR_CODES.invalid, '请求体必须是对象。')
  if (typeof request.title !== 'string') throw new ServiceError(ERROR_CODES.invalid, '标题必须是字符串。')
  if (typeof request.summary !== 'string') throw new ServiceError(ERROR_CODES.invalid, '正文必须是字符串。')
  if (!Array.isArray(request.tags)) throw new ServiceError(ERROR_CODES.invalid, '标签必须是字符串数组。')
  if (!(MEMORY_TYPES as readonly string[]).includes(request.type)) {
    throw new ServiceError(ERROR_CODES.invalid, `未知类别：${String(request.type)}`)
  }
  if (!(CONFIDENCE_LEVELS as readonly string[]).includes(request.confidence)) {
    throw new ServiceError(ERROR_CODES.invalid, `未知置信度：${String(request.confidence)}`)
  }
  if (request.status !== undefined && !(MEMORY_STATUSES as readonly string[]).includes(request.status)) {
    throw new ServiceError(ERROR_CODES.invalid, `未知状态：${String(request.status)}`)
  }
  if (request.title.trim().length === 0) throw new ServiceError(ERROR_CODES.invalid, '标题不能为空。')
  if (request.title.length > 300) throw new ServiceError(ERROR_CODES.invalid, '标题过长（上限 300 字符）。')
  if (request.summary.length > 20000) throw new ServiceError(ERROR_CODES.invalid, '正文过长（上限 20000 字符）。')
  if (!Number.isFinite(request.importance)) throw new ServiceError(ERROR_CODES.invalid, '重要程度必须是数字。')
  for (const tag of request.tags) {
    if (typeof tag !== 'string' || tag.trim().length === 0) throw new ServiceError(ERROR_CODES.invalid, '标签不能为空。')
  }
}

/** Group adjacent journal rows that were emitted by the same operation. */
export function groupJournalChangeSets(rows: readonly JournalEntry[]): JournalChangeSet[] {
  const groups: JournalChangeSet[] = []
  const sameInstant = (left: string, right: string): boolean => {
    const a = Date.parse(left)
    const b = Date.parse(right)
    return Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= 1500
  }
  for (const row of rows) {
    const previous = groups[groups.length - 1]
    const related = row.related ?? []
    if (
      previous !== undefined
      && sameInstant(previous.at, row.at)
      && (previous.source ?? '') === (row.source ?? '')
      && (previous.id === row.id || previous.relatedIds.includes(row.id) || related.includes(previous.id))
    ) {
      previous.entries.push(row)
      previous.relatedIds = [...new Set([...previous.relatedIds, ...related, row.id])].filter((value) => value !== previous.id)
      previous.ops = [...new Set([...previous.ops, row.op])]
      continue
    }
    groups.push({
      key: row.at + ':' + row.id + ':' + row.op,
      at: row.at,
      ops: [row.op],
      id: row.id,
      relatedIds: [...new Set(related)],
      reason: row.reason,
      ...(row.source === undefined ? {} : { source: row.source }),
      entries: [row],
    })
  }
  return groups
}

function statusToOp(status: MemoryStatus): JournalEntry['op'] {
  switch (status) {
    case 'archived':
      return 'archive'
    case 'stale':
      return 'stale'
    case 'superseded':
      return 'supersede'
    case 'conflict':
      return 'conflict'
    case 'active':
      return 'confirm'
    default:
      return 'update'
  }
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min
  return Math.max(min, Math.min(max, value))
}

/**
 * Append `extra` to `base` unless it is already there.
 *
 * Confirming a candidate that was judged a duplicate must not double the
 * survivor's summary or evidence text; when the text is new (a real supplement)
 * it is appended in the same `\n\n`-separated form the rest of the plugin uses.
 */
function appendUnique(base: string, extra: string): string {
  const trimmedBase = base.trim()
  const trimmedExtra = extra.trim()
  if (trimmedExtra.length === 0) return trimmedBase
  if (trimmedBase.includes(trimmedExtra)) return trimmedBase
  return trimmedBase.length === 0 ? trimmedExtra : `${trimmedBase}\n\n${trimmedExtra}`
}

function top(records: readonly IndexRecord[], score: (record: IndexRecord) => number, limit: number): WireHit[] {
  return [...records]
    .sort((a, b) => score(b) - score(a))
    .slice(0, limit)
    .map(wrapHit)
}

function wrapHit(record: IndexRecord): WireHit {
  return { record, score: 0, reasons: [], matchedTerms: [] }
}


/** Distinct recorded project scopes, with bounded counts for the search facets. */
export function projectCounts(records: readonly IndexRecord[]): { project: string; active: number; total: number }[] {
  const counts = new Map<string, { active: number; total: number }>()
  for (const record of records) {
    const project = record.project?.trim()
    if (project === undefined || project.length === 0) continue
    const current = counts.get(project) ?? { active: 0, total: 0 }
    current.total += 1
    if (record.status === 'active') current.active += 1
    counts.set(project, current)
  }
  return [...counts.entries()]
    .map(([project, value]) => ({ project, ...value }))
    .sort((left, right) => (right.active - left.active) || left.project.localeCompare(right.project))
    .slice(0, 40)
}

/** Advisory health scan. Pure, bounded, and never mutates a memory. */
const RECALL_AUDIT_LIMIT = 200
const HEALTH_STALE_DAYS = 90
const HEALTH_SIMILARITY = 0.72
const HEALTH_MAX_ITEMS = 12

export function healthFromRecords(records: readonly IndexRecord[], now = Date.now()): OverviewResponse['health'] {
  const active = records.filter((record) => record.status === 'active')
  const stale = active.filter((record) => {
      const updated = Date.parse(record.updatedAt)
      return Number.isFinite(updated) && now - updated >= HEALTH_STALE_DAYS * 86_400_000
    })
    .sort((a, b) => Date.parse(a.updatedAt) - Date.parse(b.updatedAt))
    .slice(0, HEALTH_MAX_ITEMS)
    .map(wrapHit)

  const similar: OverviewResponse['health']['similar'] = []
  for (let leftIndex = 0; leftIndex < active.length; leftIndex += 1) {
    const left = active[leftIndex]!
    const leftTerms = comparisonTerms(left.title + "\n" + left.preview)
    if (leftTerms.size === 0) continue
    for (let rightIndex = leftIndex + 1; rightIndex < active.length; rightIndex += 1) {
      const right = active[rightIndex]!
      if (left.type !== right.type) continue
      const rightTerms = comparisonTerms(right.title + "\n" + right.preview)
      const similarity = overlapCoefficient(leftTerms, rightTerms)
      if (similarity < HEALTH_SIMILARITY) continue
      similar.push({
        left: wrapHit(left),
        right: wrapHit(right),
        similarity: Math.round(similarity * 100) / 100,
        reason: "标题/摘要关键词重合 " + String(Math.round(similarity * 100)) + "%",
      })
    }
  }
  similar.sort((a, b) => b.similarity - a.similarity)
  return { stale, similar: similar.slice(0, HEALTH_MAX_ITEMS) }
}

/** Upper bound on remembered turn keys; older keys are evicted first. */
const MAX_HANDLED_TURNS = 500

/**
 * Whether two candidates are about the same subject.
 *
 * Used for two things: not stacking duplicate Inbox entries across repeated
 * turns, and preferring a model candidate over the rule candidate that found the
 * same fact. Same type plus a high topical overlap is the signal.
 */
export function sameCandidateSubject(a: MemoryCandidate, b: MemoryCandidate): boolean {
  if (a.type !== b.type) return false
  const left = comparisonTerms(`${a.title}\n${a.summary}`)
  const right = comparisonTerms(`${b.title}\n${b.summary}`)
  return overlapCoefficient(left, right) >= 0.7
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

