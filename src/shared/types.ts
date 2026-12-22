/**
 * DSH Memory Vault — shared memory model.
 *
 * This module is imported by both the Host half and the Client half, so it must
 * stay free of Node built-ins and of any `@deepseek-ai/*` import.
 *
 * @module dsh-longterm-memory/shared/types
 */

/** The current on-disk metadata schema version; bumped by a migration when the shape changes. */
export const FRONTMATTER_SCHEMA_VERSION = 1

/**
 * Memory categories. The nine product categories map onto these eight types plus
 * the `pending`/`archived`/`superseded`/`conflict` statuses.
 */
export const MEMORY_TYPES = [
  'profile',
  'preference',
  'project',
  'project-state',
  'decision',
  'knowledge',
  'experience',
  'task',
] as const

export type MemoryType = (typeof MEMORY_TYPES)[number]

/** Lifecycle state of a memory. Only `active` memories are recalled as current fact. */
export const MEMORY_STATUSES = ['active', 'pending', 'stale', 'superseded', 'conflict', 'archived'] as const

export type MemoryStatus = (typeof MEMORY_STATUSES)[number]

/** How strongly a memory's content is believed. Never invented: `low` keeps a memory out of recall. */
export const CONFIDENCE_LEVELS = ['low', 'medium', 'high'] as const

export type Confidence = (typeof CONFIDENCE_LEVELS)[number]

/**
 * Which interface a memory may be read from.
 *
 * A closed enum on purpose: adding a value requires updating
 * {@link CHANNEL_VISIBILITIES} in the same edit, so no code path can silently
 * widen access by inventing a scope.
 */
export const MEMORY_VISIBILITIES = ['shared', 'desktop-private', 'qq-private', 'wechat-private'] as const

export type MemoryVisibility = (typeof MEMORY_VISIBILITIES)[number]

/** An interface that can both read and write memories. */
export const MEMORY_CHANNELS = ['desktop', 'qq', 'wechat'] as const

export type MemoryChannel = (typeof MEMORY_CHANNELS)[number]

export function isMemoryChannel(value: unknown): value is MemoryChannel {
  return typeof value === 'string' && (MEMORY_CHANNELS as readonly string[]).includes(value)
}

/** 来源可信度：决定检索与常驻注入时的权重，不改变读取权限。 */
export const SOURCE_TRUST_LEVELS = ['trusted', 'external', 'unknown'] as const
export type SourceTrust = (typeof SOURCE_TRUST_LEVELS)[number]

export function isSourceTrust(value: unknown): value is SourceTrust {
  return typeof value === 'string' && (SOURCE_TRUST_LEVELS as readonly string[]).includes(value)
}

/** 缺省按来源通道推导：桌面/未知为空视为可信，纯聊天通道视为外部。 */
export function deriveSourceTrust(channels: readonly MemoryChannel[]): SourceTrust {
  if (channels.length === 0) return 'trusted'
  if (channels.includes('desktop')) return 'trusted'
  if (channels.every((channel) => channel === 'qq' || channel === 'wechat')) return 'external'
  return 'unknown'
}

/**
 * Visibility assigned when a memory file carries no `visibility` key.
 *
 * Deliberately the **most restrictive** value. Existing vaults predate this
 * field; defaulting to `shared` would mean that upgrading the plugin silently
 * published every desktop memory to the bound QQ account. The user must
 * explicitly opt in through the migration wizard before anything becomes shared.
 */
export const DEFAULT_VISIBILITY: MemoryVisibility = 'desktop-private'

/**
 * Which visibilities each interface is allowed to read.
 *
 * The single source of truth for cross-interface access. Callers pass these
 * arrays into `QueryFilters.visibilities`; the retrieval layer only compares
 * strings, so it cannot widen access on its own.
 *
 * Note the symmetry: `desktop-private` is invisible to both chat channels, and
 * `qq-private` / `wechat-private` are invisible to the desktop **and to each
 * other**. Only `shared` is readable from more than one interface.
 */
export const CHANNEL_VISIBILITIES: Readonly<Record<MemoryChannel, readonly MemoryVisibility[]>> = {
  desktop: ['shared', 'desktop-private'],
  qq: ['shared', 'qq-private'],
  wechat: ['shared', 'wechat-private'],
}

export function isMemoryVisibility(value: unknown): value is MemoryVisibility {
  return typeof value === 'string' && (MEMORY_VISIBILITIES as readonly string[]).includes(value)
}

/** Human-facing label for each category, plus its storage directory. */
export interface TypeDescriptor {
  readonly type: MemoryType
  /** Directory inside the vault holding `active` memories of this type. */
  readonly dir: string
  readonly labelZh: string
  readonly labelEn: string
  /** Short tag attached automatically to new memories of this type. */
  readonly defaultTag: string
}

export const TYPE_DESCRIPTORS: Readonly<Record<MemoryType, TypeDescriptor>> = {
  profile: { type: 'profile', dir: 'Profile', labelZh: '用户背景', labelEn: 'Profile', defaultTag: 'profile' },
  preference: {
    type: 'preference',
    dir: 'Preferences',
    labelZh: '长期偏好',
    labelEn: 'Preference',
    defaultTag: 'preference',
  },
  project: { type: 'project', dir: 'Projects', labelZh: '项目', labelEn: 'Project', defaultTag: 'project' },
  'project-state': {
    type: 'project-state',
    dir: 'Projects/State',
    labelZh: '项目进展',
    labelEn: 'Project state',
    defaultTag: 'project-state',
  },
  decision: { type: 'decision', dir: 'Decisions', labelZh: '决策', labelEn: 'Decision', defaultTag: 'decision' },
  knowledge: { type: 'knowledge', dir: 'Knowledge', labelZh: '知识', labelEn: 'Knowledge', defaultTag: 'knowledge' },
  experience: {
    type: 'experience',
    dir: 'Experiences',
    labelZh: '经验教训',
    labelEn: 'Experience',
    defaultTag: 'experience',
  },
  task: { type: 'task', dir: 'Tasks', labelZh: '任务', labelEn: 'Task', defaultTag: 'task' },
}

/** Fixed vault directories that are not type directories. */
export const VAULT_DIRS = {
  index: 'Index',
  templates: 'Templates',
  inbox: 'Inbox',
  archive: 'Archive',
  conflicts: 'Conflicts',
  history: 'History',
  private: '.dsh-memory',
  obsidian: '.obsidian',
  /** Product configuration, NOT a fact-memory directory (design §七). */
  companion: 'Companion',
  /**
   * Shared reminder state (design WP-5: "提醒属于共享的个人事项").
   *
   * Deliberately NOT `Tasks/`: that is already the `task` memory type directory.
   * Like `Companion`, this is product state rather than a long-term fact, so the
   * whole directory is excluded from the memory index.
   */
  reminders: 'Reminders',
} as const

/** File names the plugin owns at the vault root. */
export const VAULT_ROOT_FILES = {
  readme: 'README.md',
  home: 'Memory Home.md',
  allMemories: 'Index/all-memories.md',
} as const

/**
 * The status a memory's file lives under when it is not `active`.
 * `active` and `stale` stay in the type directory; the rest move to a dedicated
 * folder so that a human browsing the vault sees what is no longer current.
 */
export const STATUS_DIRECTORY: Readonly<Partial<Record<MemoryStatus, string>>> = {
  pending: VAULT_DIRS.inbox,
  archived: VAULT_DIRS.archive,
  conflict: VAULT_DIRS.conflicts,
  superseded: VAULT_DIRS.archive,
}

/**
 * Types whose usefulness is tied to one repository/project.
 *
 * These are scoped from the session cwd when available; other types default to
 * global because a person's profile and preferences should follow them across
 * projects.
 */
export const PROJECT_SCOPED_TYPES: readonly MemoryType[] = ['project', 'project-state', 'decision', 'task']

export function isProjectScopedType(type: MemoryType): boolean {
  return PROJECT_SCOPED_TYPES.includes(type)
}

/**
 * Normalize a working directory into a stable, readable project key.
 *
 * The key is deliberately path-shaped: two checkouts of the same repository in
 * different directories should not share project state. Windows drive paths are
 * case-folded and separators are unified so the same project matches regardless
 * of how the Host spells it. The function is shared with the browser half, so it
 * must not reference Node globals.
 */
export function projectKeyFromCwd(cwd: string | null | undefined): string | undefined {
  if (cwd === null || cwd === undefined) return undefined
  const normalized = cwd.trim().replace(/\\/g, '/').replace(/\/+$/, '')
  if (normalized.length === 0) return undefined
  return (/^[a-z]:\//i.test(normalized) ? normalized.toLowerCase() : normalized).slice(0, 200)
}

/** One memory as stored in Markdown, without its body. */
export interface MemoryMeta {
  /** Stable, unique memory id, e.g. `mem_20261017t031200_a1b2c3d4`. */
  id: string
  type: MemoryType
  status: MemoryStatus
  /** ISO-8601 UTC instant the memory was first written. */
  createdAt: string
  /** ISO-8601 UTC instant of the most recent content or metadata change. */
  updatedAt: string
  /** One-line human title; also the Markdown H1. */
  title: string
  tags: string[]
  /** Confidence in the content. `low` is excluded from recall until confirmed. */
  confidence: Confidence
  /** 0-100; drives recall priority and the "important" filter. */
  importance: number
  /** Pinned memories are always considered by recall, budget permitting. */
  pinned: boolean
  /** Session ids that produced or last touched this memory. Empty when host-provided ids were unavailable. */
  sourceSessions: string[]
  /**
   * Which interfaces contributed to this memory. Provenance only — never used to
   * grant access. Access is decided by {@link visibility} alone.
   */
  sourceChannels: MemoryChannel[]
  /**
   * Which interface may read this memory.
   *
   * Missing in files written before this field existed; {@link DEFAULT_VISIBILITY}
   * applies there, which is why the default must stay restrictive.
   */
  visibility: MemoryVisibility
  /** Provenance trust; absent derives from sourceChannels (chat-only → external). */
  sourceTrust?: SourceTrust
  /** Optional start of a fact's validity window (ISO-8601 UTC). */
  validFrom?: string
  /** Optional end of a fact's validity window (ISO-8601 UTC); past it the memory is expired. */
  validUntil?: string
  /** Ids of memories this one replaces. */
  supersedes: string[]
  /** Id of the active memory that replaced this one, when superseded. */
  supersededBy?: string
  /** Ids of memories this one factually disagrees with. */
  conflictsWith: string[]
  /** Alternate names/terms used for exact and fuzzy matching. */
  aliases: string[]
  /** Free-form provenance note (how the content was established). */
  evidence: string
  /**
   * Optional project scope for project-specific facts.
   *
   * Absent or empty means a global memory. Project/state/decision/task memories
   * inherit this from the session working directory so one repository's state
   * cannot leak into another. Older notes without this field remain global.
   */
  project?: string
  /** On-disk metadata schema version. */
  schemaVersion: number
}

/**
 * A link the plugin inferred, kept apart from user-authored links.
 *
 * The reason is stored next to the target so the UI can explain *why* two
 * memories are connected; a suggestion nobody can justify is worse than none.
 */
export interface AutoLink {
  /** Link target as written in the note (normally the other memory's title). */
  target: string
  /** One short human sentence: "共享标签：架构、索引". */
  reason: string
}

/** A complete memory: metadata plus the natural-language body. */
export interface Memory extends MemoryMeta {
  /**
   * Body sections as authored. `summary` is the "核心内容" section,
   * `evidence` text lives in metadata, and `related` holds `[[wikilink]]` targets.
   */
  summary: string
  /** Extra narrative sections preserved verbatim, in document order. */
  sections: MemorySection[]
  /**
   * Frontmatter keys this plugin does not own, kept so a write never deletes a
   * user's own metadata. Never serialized as a field; it is re-emitted as-is.
   */
  extraFrontmatter?: Record<string, unknown>
  /**
   * The document body as last read, used to splice only the plugin-owned sections
   * and leave every other line untouched. Derived on read, never stored in the file.
   */
  preservedBody?: string
  /**
   * The complete original file text. Used to rewrite only plugin-owned fields at
   * the source-text level, so YAML comments, key order and quoting survive.
   */
  preservedSource?: string
  /** Links authored by the user (frontmatter/related section). */
  related: string[]
  /**
   * Links the plugin inferred at write time. Optional so notes and tests written
   * before this field existed keep working; readers treat absence as `[]`.
   */
  relatedAuto?: AutoLink[]
}

export interface MemorySection {
  heading: string
  body: string
}

/** A candidate memory that has not yet been promoted to a memory file. */
export interface MemoryCandidate {
  id: string
  type: MemoryType
  title: string
  summary: string
  tags: string[]
  confidence: Confidence
  importance: number
  sourceSessions: string[]
  /**
   * Interfaces that produced this candidate. Present so a queued candidate keeps
   * its provenance across restarts; optional because older queues lack it.
   */
  sourceChannels?: MemoryChannel[]
  /**
   * Read scope proposed for this candidate. QQ-originated candidates are
   * `qq-private`; an explicit review decision is the only way to widen it to
   * `shared` (design §六 / M-03). Optional for queues written before L2.
   */
  visibility?: MemoryVisibility
  evidence: string
  /** Project scope proposed for a candidate; absent means global. */
  project?: string
  createdAt: string
  /** Why the extractor proposed this candidate. */
  reason: string
  /** Ids of existing memories this candidate is judged to touch. */
  relatedIds: string[]
  /** The action the deterministic policy chose. */
  decision: CandidateDecision
  /** Set when the candidate was refused outright (secret, or no evidence). */
  refused?: string
}

export type CandidateDecision =
  | { action: 'create' }
  | { action: 'update'; targetId: string; rationale: string }
  | { action: 'merge'; targetIds: string[]; rationale: string }
  | { action: 'conflict'; targetId: string; rationale: string }
  | { action: 'inbox'; rationale: string }

/** A recorded change, one JSON object per journal line. */
export interface JournalEntry {
  at: string
  /** What the plugin did. */
  op:
    | 'create'
    | 'update'
    | 'delete'
    | 'archive'
    | 'stale'
    | 'supersede'
    | 'conflict'
    | 'merge'
    | 'confirm'
    | 'reject'
    | 'index-rebuild'
    | 'index-sync'
    | 'init'
    | 'migrate'
  id: string
  /** Bounded before/after summaries — never the full text, so the journal stays small and safe. */
  before?: string
  after?: string
  reason: string
  /** Session or actor that caused the change. */
  source?: string
  /** Ids of memories folded into this change. */
  related?: string[]
}

/** A group of journal rows produced by one user-visible operation. */
export interface JournalChangeSet {
  /** Stable key derived from the grouped rows (no new persisted id). */
  key: string
  at: string
  ops: JournalEntry['op'][]
  /** The primary memory id (survivor for a merge, target otherwise). */
  id: string
  relatedIds: string[]
  reason: string
  source?: string
  entries: JournalEntry[]
}

/** Index statistics surfaced in the management page. */
export interface VaultStats {
  total: number
  byType: Record<string, number>
  byStatus: Record<string, number>
  pending: number
  conflicts: number
  stale: number
  archived: number
  pinned: number
  /** Memories whose file mtime/size differs from the indexed ones. */
  outOfSync: number
}

export interface VaultInfo {
  /** Absolute vault path. */
  path: string
  /** True when the vault already existed and was reused rather than created. */
  reused: boolean
  /** Whether the vault directory carries our marker. */
  initialized: boolean
  /** Whether the vault is a real Obsidian vault (has a `.obsidian` directory). */
  obsidianVault: boolean
  stats: VaultStats
  /** Index freshness. */
  index: {
    builtAt: string | null
    count: number
    /** False when the persisted index was rejected/corrupt and rebuilt. */
    healthy: boolean
    /** Path of the persisted index file. */
    path: string
  }
}

/** Detection outcome for the first-run / path-selection flow. */
export interface VaultDiscovery {
  /** Environment the host half is running in, as far as it can be proven. */
  environment: 'desktop' | 'web' | 'node'
  /** Whether local filesystem access is available at all. */
  filesystem: boolean
  /** Obsidian installations/vaults confirmed on this machine. */
  obsidian: {
    detected: boolean
    /** Path of the Obsidian configuration file that was read, when one was. */
    configPath: string | null
    /** Vaults that were confirmed to exist and look like Obsidian vaults. */
    vaults: string[]
  }
  /** The vault currently in effect, when one is configured/reusable. */
  current: string | null
  /** Ordered, de-duplicated candidates for a new vault. */
  candidates: string[]
  /** Whether the caller must pick a path before initialization can proceed. */
  needsChoice: boolean
  /** Human-readable explanation of the decision. */
  rationale: string
  /** Non-fatal problems worth showing. */
  warnings: string[]
}

export function typeDir(type: MemoryType, status: MemoryStatus): string {
  const override = STATUS_DIRECTORY[status]
  if (override !== undefined) return override
  return TYPE_DESCRIPTORS[type].dir
}

export function isMemoryType(value: unknown): value is MemoryType {
  return typeof value === 'string' && (MEMORY_TYPES as readonly string[]).includes(value)
}

export function isMemoryStatus(value: unknown): value is MemoryStatus {
  return typeof value === 'string' && (MEMORY_STATUSES as readonly string[]).includes(value)
}

/** Statuses that may be presented to the model as current fact. */
export const RECALLABLE_STATUSES: readonly MemoryStatus[] = ['active']

/** Statuses that are human-readable but must not be presented as current fact. */
export const NON_CURRENT_STATUSES: readonly MemoryStatus[] = ['stale', 'superseded', 'archived', 'conflict']
