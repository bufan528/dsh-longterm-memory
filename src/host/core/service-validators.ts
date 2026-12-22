/**
 * Runtime boundary validators and config merging helpers for `MemoryService`.
 *
 * Extracted from `service.ts` so HTTP/config validation stays isolated from
 * vault orchestration logic.
 *
 * @module dsh-longterm-memory/host/core/service-validators
 */

import {
  CONFIDENCE_LEVELS,
  MEMORY_STATUSES,
  MEMORY_TYPES,
} from '../../shared/types.js'
import {
  ERROR_CODES,
  type MergeRequest,
  type PluginSettings,
  type SaveRequest,
} from '../../shared/protocol.js'
import {
  CHANNEL_MODES,
  QQ_LINKAGE_MODES,
  QQ_WRITE_MODES,
  normalizeQqLinkage,
  type QqLinkageConfig,
  type QqLinkagePatch,
} from '../../shared/qq-linkage.js'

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

const BOOLEAN_SETTINGS = [
  'enableTools', 'enablePromptSection', 'enablePerStepRecall', 'enableAutoExtraction',
  'enableLlmExtraction', 'redactSecrets', 'sensitiveNeedsConfirmation',
  // Typed so a stray `"no"` cannot be read as "on" by the prompt builder, which
  // tests `!== false`.
  'enableStickerAutoCollect',
  // Fail-closed by default; a stray "yes" must not open the gate.
  'trustLocalSessions',
  // Optional semantic channel is opt-in.
  'semanticSearch',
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
  for (const key of ['embeddingEndpoint', 'embeddingModel', 'gitSyncRemote'] as const) {
    const value = (patch as Record<string, unknown>)[key]
    if (value !== undefined && typeof value !== 'string') {
      throw new ServiceError(ERROR_CODES.invalid, `设置 ${key} 必须是字符串。`)
    }
  }
  const endpoint = (patch as Record<string, unknown>)['embeddingEndpoint']
  if (typeof endpoint === 'string' && endpoint.length > 500) {
    throw new ServiceError(ERROR_CODES.invalid, 'embeddingEndpoint 过长。')
  }
  const model = (patch as Record<string, unknown>)['embeddingModel']
  if (typeof model === 'string' && model.length > 120) {
    throw new ServiceError(ERROR_CODES.invalid, 'embeddingModel 过长。')
  }
  const gitRemote = (patch as Record<string, unknown>)['gitSyncRemote']
  if (typeof gitRemote === 'string' && gitRemote.trim().length === 0) {
    throw new ServiceError(ERROR_CODES.invalid, 'gitSyncRemote 不能为空。')
  }
  if (typeof gitRemote === 'string' && gitRemote.length > 100) {
    throw new ServiceError(ERROR_CODES.invalid, 'gitSyncRemote 过长。')
  }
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
