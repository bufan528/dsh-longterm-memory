/**
 * Structural consumer contracts and wire normalizers for the plugin RPC layer.
 *
 * All data coming from peer plugins (QQ, WeChat, Companion bridges) is treated
 * as untrusted and validated into flat wire shapes before reaching the UI.
 *
 * @module dsh-longterm-memory/host/dsh/routes-wire
 */

import type {
  CompanionWire,
  EvolutionWire,
  OwnerBindingStatusWire,
  ReminderWire,
  StickerPolicyResponse,
  StickerWire,
} from '../../shared/protocol.js'
import {
  DEFAULT_STICKER_POLICY,
  normalizePolicy,
  normalizePolicyState,
  type StickerPolicy,
  type StickerPolicyState,
} from '../../shared/sticker-pick.js'
import type { CompanionDocuments } from '../companion/documents.js'
import type { CompanionService } from '../companion/service.js'

/**
 * Sticker size accepted over RPC. Deliberately below the QQ plugin's own 8 MiB
 * cap so one import still fits inside the shared request-body ceiling; a chat
 * sticker has no business being larger.
 */
export const MAX_STICKER_BYTES = 5 * 1024 * 1024
/** Base64 of 5 MiB (6 990 508 chars), refused before decoding. */
export const MAX_STICKER_BASE64 = 7_000_000

/**
 * Largest file the page will pull back for a thumbnail.
 *
 * A preview only has to be recognisable in a 132px tile; inlining a 4 MiB GIF
 * as base64 would cost far more than it shows. Oversized files fall back to a
 * placeholder and are unaffected for sending.
 */
export const MAX_THUMB_BYTES = 640 * 1024
/** Bounded cache: ids are content hashes, so an entry can never go stale. */
export const THUMB_CACHE_LIMIT = 240
export const THUMB_CACHE = new Map<string, string>()
export const THUMB_MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
}

export function markdownFiles(value: unknown): { name: string; content: string }[] {
  if (!Array.isArray(value)) return []
  return value.slice(0, 40).flatMap((entry) => {
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) return []
    const row = entry as Record<string, unknown>
    return typeof row['name'] === 'string' && typeof row['content'] === 'string'
      ? [{ name: row['name'].slice(0, 500), content: row['content'] }]
      : []
  })
}

export function optionalStrings(value: unknown): string[] | undefined {
  return Array.isArray(value)
    ? value.filter((v): v is string => typeof v === 'string')
    : undefined
}

/** Unlike `optionalString`, an explicit empty string is a real value (clear it). */
export function optionalText(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

/**
 * Example exchanges.
 *
 * A present-but-empty array clears them; a malformed entry is dropped rather
 * than failing the whole save, because the UI builds these from two text
 * fields and a half-typed row should not block the rest of the persona.
 */
export function optionalExamples(value: unknown): { user: string; assistant: string }[] | undefined {
  if (!Array.isArray(value)) return undefined
  const out: { user: string; assistant: string }[] = []
  for (const entry of value) {
    if (entry === null || typeof entry !== 'object') continue
    const row = entry as Record<string, unknown>
    const user = typeof row['user'] === 'string' ? row['user'] : ''
    const assistant = typeof row['assistant'] === 'string' ? row['assistant'] : ''
    // Half-typed rows are dropped instead of failing the save: the page writes
    // the whole persona at once, and a blank second box must not block it.
    if (user.trim() === '' || assistant.trim() === '') continue
    out.push({ user, assistant })
  }
  return out
}

export function companionWire(companion: CompanionService, docs: CompanionDocuments): CompanionWire {
  const status = companion.status()
  return {
    available: status.available,
    usingDefault: status.usingDefault,
    problems: status.problems,
    revision: status.revision,
    documents: {
      name: docs.persona.name,
      identity: docs.persona.identity,
      temperament: docs.persona.temperament,
      address: docs.persona.address,
      languageHabits: docs.persona.languageHabits,
      boundaries: [...docs.persona.boundaries],
      scenario: docs.persona.scenario,
      catchphrases: [...docs.persona.catchphrases],
      avoid: [...docs.persona.avoid],
      examples: docs.persona.examples.map((example) => ({ ...example })),
      tone: docs.style.tone,
      notes: docs.style.notes,
      quietTriggers: [...docs.policy.quietTriggers],
      stopTriggers: [...docs.policy.stopTriggers],
    },
  }
}

/**
 * 聊天通道绑定服务的最小消费面（与 dsh-qqbot-merge 的 identity contract 对齐）。
 *
 * 微信桥接只要实现同一个形状，就能复用这一整套配对 / 解绑流程；账号信息里的
 * `platform` 决定页面显示成 QQ 还是微信。
 */
export interface QqbotContextLike {
  contract?: { name?: string; version?: number }
  createPairCode(now?: Date): { code: string; expiresAt: string; ttlMs: number }
  getStatus(): {
    bound: boolean
    ownerId: string | null
    qq: { platform: string; appIdMasked: string; openidMasked: string; boundAt: string } | null
    /** 通道中立别名：支持它的桥接可以只填这一项。 */
    account?: { platform: string; appIdMasked: string; openidMasked: string; boundAt: string } | null
  }
  unbind(): { bound: boolean; ownerId: string | null; qq: unknown }
}

/**
 * 把绑定服务的状态翻译成 wire。
 *
 * @param service - 绑定服务（QQ 或微信桥接，形状相同）。
 * @param channel - 该服务属于哪个通道，用于填充 `account.channel`。
 */
export function ownerStatusFrom(service: QqbotContextLike | undefined, channel: 'qq' | 'wechat' = 'qq'): OwnerBindingStatusWire {
  if (!service || typeof service.getStatus !== 'function') {
    return { available: false, bound: false, ownerId: null, account: null }
  }
  const status = service.getStatus()
  const account = status.qq ?? status.account ?? null
  return {
    available: true,
    bound: status.bound,
    ownerId: status.ownerId,
    account: account === null ? null : { channel, ...account },
  }
}

/**
 * `life-agent@v1` 的最小消费面（design §九.C）。
 *
 * 刻意只用结构化类型、不 import QQ 插件：两个插件之间不允许静态依赖，加载顺序
 * 也不能决定可用性。所有字段都当 `unknown` 校验，插件返回什么形状都不能直接
 * 透传给页面。
 */
export interface LifeAgentLike {
  contract?: unknown
  enabled?: unknown
  management?: {
    stickers?: {
      rootDir?: unknown
      droppedCount?: unknown
      list: () => unknown
      setEnabled: (id: string, enabled: boolean) => Promise<unknown>
      setFavorite: (id: string, favorite: boolean) => Promise<unknown>
      remove: (id: string) => Promise<unknown>
      importBytes?: (
        bytes: Uint8Array,
        fileName: string,
        input: { description?: string; tags?: string[] },
      ) => Promise<unknown>
    } | null
    reminders?: {
      list: () => Promise<unknown>
      create: (input: {
        title: string
        note?: string
        dueAt: string
        repeat?: { unit: 'day' | 'week' | 'month'; interval: number } | null
      }) => Promise<unknown>
      cancel: (id: string) => Promise<unknown>
      complete: (id: string) => Promise<unknown>
      reschedule: (id: string, dueAt: string) => Promise<unknown>
      queueSize?: unknown
      deliveryStatus?: unknown
    } | null
    /** Where the reminder rows actually live. */
    storeKind?: unknown
  } | null
}

/**
 * The sticker surface both owners implement: the Vault store
 * (`sticker-library@v1`) and the QQ plugin's `life-agent@v1` bridge. Structural
 * typing only — no static import across plugin boundaries (design §九.C).
 */
export interface StickerLibraryLike {
  rootDir: string | null
  droppedCount?: number
  load?: () => Promise<unknown>
  refresh?: () => Promise<unknown>
  list: () => unknown
  /** Optional: only the vault-owned store can resolve one record by id. */
  get?: (id: string) => unknown
  setEnabled: (id: string, enabled: boolean) => Promise<unknown>
  setFavorite: (id: string, favorite: boolean) => Promise<unknown>
  /** Optional: rewriting description/tags needs the row itself, not just its flags. */
  setMeta?: (id: string, input: { description?: string; tags?: string[] }) => Promise<unknown>
  remove: (id: string) => Promise<unknown>
  importBytes?: (
    bytes: Uint8Array,
    fileName: string,
    input: { description?: string; tags?: string[]; source?: 'import' | 'incoming' | 'stolen' | 'other' },
  ) => Promise<unknown>
  /** Optional: the send rhythm lives beside the catalogue, not inside it. */
  readPolicyFile?: () => Promise<{ policy: StickerPolicy; state: StickerPolicyState }>
  writePolicyFile?: (policy: StickerPolicy, state: StickerPolicyState) => Promise<unknown>
  pathOf?: (id: string) => string | null
}

/** Persona-evolution queue surface (see `companion/evolution.ts`). */
export interface EvolutionServiceLike {
  list: () => unknown | Promise<unknown>
  scan: () => Promise<unknown>
  apply: (id: string) => Promise<{ ok: boolean; reason?: string }>
  dismiss: (id: string) => Promise<boolean>
  revert: (id: string) => Promise<{ ok: boolean; reason?: string }>
}

/** Same shape for reminders: Vault `reminder-service@v1` or the plugin runtime. */
export interface ReminderServiceLike {
  available?: boolean
  list: () => Promise<unknown>
  create: (input: {
    title: string
    note?: string
    dueAt: string
    repeat?: { unit: 'day' | 'week' | 'month'; interval: number } | null
  }) => Promise<unknown>
  cancel: (id: string) => Promise<unknown>
  complete: (id: string) => Promise<unknown>
  reschedule: (id: string, dueAt: string) => Promise<unknown>
  queueSize?: unknown
  deliveryStatus?: unknown
  /** Delivery rhythm. Optional: the QQ bridge does not implement it. */
  policy?: () => Promise<ReminderPolicyShape>
  updatePolicy?: (patch: Record<string, unknown>) => Promise<ReminderPolicyShape>
  dueSummary?: () => Promise<{ dueNow: number; deferred: number; summary: string }>
}

/** The shape `reminderPolicy` returns; kept flat for the wire. */
export interface ReminderPolicyShape {
  quietHours: { start: number; end: number } | null
  backoffBase: number
  backoffMinutes: number
  maxAttempts: number
}

/** Why the management bridge is not usable, in words the page can show. */
export function lifeAgentReason(life: LifeAgentLike | undefined, what: 'stickers' | 'reminders'): string | null {
  if (life === undefined || life === null) {
    return '未发现 life-agent@v1：请确认 dsh-qqbot-merge 插件已加载，且其配置中 profile 目录可解析。'
  }
  if (life.management === undefined || life.management === null) {
    return 'life-agent@v1 已加载，但该版本未暴露管理接口（需要 dsh-qqbot-merge ≥ 本版本）。'
  }
  const surface = what === 'stickers' ? life.management.stickers : life.management.reminders
  if (surface === undefined || surface === null) {
    return what === 'stickers'
      ? 'QQ 插件未建立表情图库（缺少可写的 profile 目录）。'
      : 'QQ 插件未建立提醒存储（缺少可写的 profile 目录）。'
  }
  return null
}

/** One evolution suggestion as the page sees it; unknown rows are dropped. */
export function toEvolutionWire(raw: unknown): EvolutionWire | null {
  if (raw === null || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const id = r['id']
  const field = r['field']
  const status = r['status']
  if (typeof id !== 'string' || id.length === 0 || id.length > 64) return null
  if (field !== 'address' && field !== 'catchphrases' && field !== 'avoid' && field !== 'tone') return null
  if (status !== 'pending' && status !== 'applied' && status !== 'dismissed' && status !== 'reverted') return null
  const confidence = r['confidence']
  return {
    id,
    field,
    proposed: typeof r['proposed'] === 'string' ? r['proposed'].slice(0, 60) : '',
    reason: typeof r['reason'] === 'string' ? r['reason'].slice(0, 200) : '',
    evidence: Array.isArray(r['evidence'])
      ? r['evidence'].filter((v): v is string => typeof v === 'string').slice(0, 6)
      : [],
    confidence: confidence === 'high' || confidence === 'medium' ? confidence : 'low',
    createdAt: typeof r['createdAt'] === 'string' ? r['createdAt'] : '',
    status,
  }
}

/** Normalise whatever a sticker surface returned into policy + counters. */
export function asPolicyState(raw: unknown): { policy: StickerPolicy; state: StickerPolicyState } {
  const obj = (raw !== null && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  return { policy: normalizePolicy(obj['policy']), state: normalizePolicyState(obj['state']) }
}

/**
 * The send rhythm as the page sees it.
 *
 * `available:false` rather than an error when the surface is a bridge without a
 * policy: the page hides the card, and the rest of the library still works.
 */
export async function readStickerPolicy(surface: StickerLibraryLike): Promise<StickerPolicyResponse> {
  const empty: StickerPolicyResponse = {
    available: false,
    reason: '当前表情图库实现不支持发送策略。',
    policy: { ...DEFAULT_STICKER_POLICY },
    state: { lastSentAt: null, sentLast24h: 0 },
  }
  if (typeof surface.readPolicyFile !== 'function') return empty
  const { policy, state } = asPolicyState(await surface.readPolicyFile().catch(() => null))
  return {
    available: true,
    reason: null,
    policy: {
      minGapMinutes: policy.minGapMinutes,
      maxPer24h: policy.maxPer24h,
      probability: policy.probability,
      quietTags: policy.quietTags,
    },
    state: { lastSentAt: state.lastSentAt, sentLast24h: state.sentLast24h },
  }
}

export function toStickerWire(raw: unknown): StickerWire | null {
  if (raw === null || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const id = r['id']
  const file = r['file']
  if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(id)) return null
  // A basename only: the management page must never receive a path.
  if (typeof file !== 'string' || file.length === 0 || /[/\\]/.test(file) || file.includes('..')) return null
  return {
    id,
    file,
    description: typeof r['description'] === 'string' ? r['description'].slice(0, 200) : '',
    tags: Array.isArray(r['tags'])
      ? r['tags'].filter((t): t is string => typeof t === 'string').slice(0, 12)
      : [],
    enabled: r['enabled'] === true,
    favorite: r['favorite'] === true,
    usedCount: typeof r['usedCount'] === 'number' && Number.isFinite(r['usedCount']) ? r['usedCount'] : 0,
    bytes: typeof r['bytes'] === 'number' && Number.isFinite(r['bytes']) ? r['bytes'] : 0,
    addedAt: typeof r['addedAt'] === 'string' ? r['addedAt'] : '',
    ...(r['source'] === 'import' || r['source'] === 'incoming' || r['source'] === 'stolen' || r['source'] === 'other'
      ? { source: r['source'] }
      : {}),
  }
}

const REMINDER_STATUSES = ['pending', 'done', 'cancelled'] as const
const REMINDER_DELIVERY = ['waiting', 'deferred', 'delivered'] as const
const REPEAT_UNITS = ['day', 'week', 'month'] as const

export function toReminderWire(raw: unknown): ReminderWire | null {
  if (raw === null || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const id = r['id']
  const title = r['title']
  const status = r['status']
  const delivery = r['delivery']
  if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(id)) return null
  if (typeof title !== 'string' || title.trim().length === 0 || title.length > 200) return null
  if (typeof status !== 'string' || !(REMINDER_STATUSES as readonly string[]).includes(status)) return null
  if (typeof delivery !== 'string' || !(REMINDER_DELIVERY as readonly string[]).includes(delivery)) return null
  const dueAt = r['dueAt']
  if (typeof dueAt !== 'string' || Number.isNaN(Date.parse(dueAt))) return null
  const repeatRaw = r['repeat']
  let repeat: ReminderWire['repeat'] = null
  if (repeatRaw !== null && typeof repeatRaw === 'object') {
    const rep = repeatRaw as Record<string, unknown>
    const unit = rep['unit']
    const interval = rep['interval']
    if (typeof unit === 'string' && (REPEAT_UNITS as readonly string[]).includes(unit)
      && typeof interval === 'number' && Number.isInteger(interval) && interval >= 1 && interval <= 365) {
      repeat = { unit: unit as 'day' | 'week' | 'month', interval }
    }
  }
  return {
    id,
    title,
    note: typeof r['note'] === 'string' ? r['note'].slice(0, 1000) : '',
    dueAt,
    status: status as ReminderWire['status'],
    repeat,
    delivery: delivery as ReminderWire['delivery'],
    createdAt: typeof r['createdAt'] === 'string' ? r['createdAt'] : '',
    updatedAt: typeof r['updatedAt'] === 'string' ? r['updatedAt'] : '',
    attempts: typeof r['attempts'] === 'number' && Number.isFinite(r['attempts']) ? r['attempts'] : 0,
    lastAttemptAt: typeof r['lastAttemptAt'] === 'string' ? r['lastAttemptAt'] : null,
  }
}

export function normalizeDeliveryStatus(raw: unknown): { windowOpen: boolean; remainingReplies: number } | null {
  if (raw === null || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const remaining = r['remainingReplies']
  return {
    windowOpen: r['windowOpen'] === true,
    remainingReplies: typeof remaining === 'number' && Number.isFinite(remaining) ? remaining : 0,
  }
}

/**
 * Flatten the plugin's `ImportOutcome` union into one wire shape. An unexpected
 * shape becomes a refusal, never a silent success.
 */
export function normalizeImportOutcome(raw: unknown): {
  id: string | null; duplicate: boolean; reason: string | null; item: StickerWire | null
} {
  if (raw === null || typeof raw !== 'object') {
    return { id: null, duplicate: false, reason: '导入结果无法识别。', item: null }
  }
  const r = raw as Record<string, unknown>
  if (r['ok'] !== true) {
    return {
      id: null,
      duplicate: false,
      reason: typeof r['reason'] === 'string' ? r['reason'] : '导入被拒绝。',
      item: null,
    }
  }
  const item = toStickerWire(r['record'])
  if (item === null) return { id: null, duplicate: false, reason: '导入返回的记录结构无法校验。', item: null }
  return { id: item.id, duplicate: r['duplicate'] === true, reason: null, item }
}
