/**
 * Companion, persona, evolution, sticker, and reminder RPC handlers.
 *
 * Extracted from `routes.ts` so the core memory RPC surface and the optional
 * life/companion surface stay independently readable and maintainable.
 *
 * @module dsh-longterm-memory/host/dsh/routes-companion
 */

import { readFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import {
  ERROR_CODES,
  type EvolutionWire,
  type ReminderPolicyResponse,
  type ReminderWire,
  type StickerPolicyWire,
  type StickerWire,
} from '../../shared/protocol.js'
import { DEFAULT_REMINDER_POLICY } from '../../shared/reminder-policy.js'
import { DEFAULT_STICKER_POLICY, normalizePolicy } from '../../shared/sticker-pick.js'
import { ServiceError } from '../core/service.js'
import type { CompanionService } from '../companion/service.js'
import { buildVoicePreview, normalizeUtterance, sanitizeReply } from '../companion/try-voice.js'
import type { DshLlmAdapter } from './llm.js'
import { asRecord, optionalString, requireString } from './routes-security.js'
import {
  MAX_STICKER_BASE64,
  MAX_STICKER_BYTES,
  MAX_THUMB_BYTES,
  THUMB_CACHE,
  THUMB_CACHE_LIMIT,
  THUMB_MIME,
  asPolicyState,
  companionWire,
  lifeAgentReason,
  normalizeDeliveryStatus,
  normalizeImportOutcome,
  optionalExamples,
  optionalStrings,
  optionalText,
  readStickerPolicy,
  toEvolutionWire,
  toReminderWire,
  toStickerWire,
  type EvolutionServiceLike,
  type LifeAgentLike,
  type ReminderServiceLike,
  type StickerLibraryLike,
} from './routes-wire.js'

const REPEAT_UNITS = ['day', 'week', 'month'] as const

export interface CompanionDispatchDeps {
  companion?: CompanionService
  getLifeAgent?: () => LifeAgentLike | undefined
  getStickerLibrary?: () => StickerLibraryLike | undefined
  getReminderService?: () => ReminderServiceLike | undefined
  getVoiceAdapter?: () => Promise<DshLlmAdapter>
  getEvolution?: () => EvolutionServiceLike | undefined
}

const COMPANION_METHODS = new Set([
  'companionStatus',
  'updateCompanion',
  'companionPresets',
  'companionApplyPreset',
  'companionFillAnchors',
  'personaTry',
  'reminderPolicy',
  'reminderPolicyUpdate',
  'stickerPolicy',
  'stickerPolicyUpdate',
  'evolutionList',
  'evolutionScan',
  'evolutionApply',
  'evolutionRevert',
  'evolutionDismiss',
  'stickerLibrary',
  'stickerThumb',
  'stickerImport',
  'stickerUpdate',
  'stickerDelete',
  'reminderList',
  'reminderCreate',
  'reminderCancel',
  'reminderComplete',
  'reminderReschedule',
])

export function isCompanionMethod(method: string): boolean {
  return COMPANION_METHODS.has(method)
}

export async function dispatchCompanionMethod(
  method: string,
  payload: Record<string, unknown>,
  deps: CompanionDispatchDeps,
): Promise<unknown> {
  const { companion, getLifeAgent, getStickerLibrary, getReminderService, getVoiceAdapter, getEvolution } = deps

  /** Vault library first, QQ plugin bridge second. */
  const resolveStickers = (): { surface: StickerLibraryLike; source: 'vault' | 'plugin' } | { reason: string } => {
    const local = getStickerLibrary?.()
    if (local !== undefined && local !== null && typeof local.list === 'function') {
      if (local.rootDir === null || local.rootDir === undefined) {
        return { reason: '记忆库尚未就绪，表情图库暂时不可用。' }
      }
      return { surface: local, source: 'vault' }
    }
    const life = getLifeAgent?.()
    const stickers = life?.management?.stickers
    if (stickers !== undefined && stickers !== null) {
      // The bridge is structurally compatible; its fields are typed `unknown`
      // because nothing may be trusted from another plugin's object.
      return { surface: stickers as unknown as StickerLibraryLike, source: 'plugin' }
    }
    return { reason: lifeAgentReason(life, 'stickers') ?? '表情图库不可用。' }
  }

  /**
   * Reminder delivery rhythm.
   *
   * Only the Vault-side service implements it. When the page is reading through
   * the QQ bridge, the card says so instead of pretending the policy is default.
   */
  const readReminderPolicy = async (): Promise<ReminderPolicyResponse> => {
    const reminders = getReminderService?.()
    if (reminders === undefined || typeof reminders.policy !== 'function') {
      return {
        available: false,
        reason: '投递策略需要本插件的提醒服务；当前仅连着 QQ 桥接。',
        policy: { ...DEFAULT_REMINDER_POLICY, quietHours: DEFAULT_REMINDER_POLICY.quietHours },
        due: { dueNow: 0, deferred: 0, summary: '' },
      }
    }
    const policy = await reminders.policy()
    const due = typeof reminders.dueSummary === 'function'
      ? await reminders.dueSummary()
      : { dueNow: 0, deferred: 0, summary: '' }
    return { available: true, reason: null, policy: { ...policy }, due }
  }

  /** Same idea for reminders: Vault service first, plugin runtime as fallback. */
  const resolveReminders = (): { surface: ReminderServiceLike; source: 'vault' | 'plugin' } | { reason: string } => {
    const local = getReminderService?.()
    if (local !== undefined && local !== null && typeof local.list === 'function') {
      if (local.available !== true) return { reason: '记忆库尚未就绪，提醒暂时不可用。' }
      return { surface: local, source: 'vault' }
    }
    const life = getLifeAgent?.()
    const reminders = life?.management?.reminders
    if (reminders !== undefined && reminders !== null) return { surface: reminders, source: 'plugin' }
    return { reason: lifeAgentReason(life, 'reminders') ?? '提醒存储不可用。' }
  }

  switch (method) {
    case 'companionStatus':
      if (companion === undefined) return null
      return companionWire(companion, await companion.load())
    case 'updateCompanion': {
      if (companion === undefined) {
        throw new ServiceError(ERROR_CODES.internal, 'Companion 服务不可用，无法保存人格配置。')
      }
      const docs = await companion.update({
        ...(optionalString(payload['name']) === undefined ? {} : { name: optionalString(payload['name']) }),
        ...(optionalString(payload['identity']) === undefined ? {} : { identity: optionalString(payload['identity']) }),
        ...(optionalString(payload['temperament']) === undefined ? {} : { temperament: optionalString(payload['temperament']) }),
        ...(optionalString(payload['address']) === undefined ? {} : { address: optionalString(payload['address']) }),
        ...(optionalString(payload['languageHabits']) === undefined ? {} : { languageHabits: optionalString(payload['languageHabits']) }),
        ...(optionalStrings(payload['boundaries']) === undefined ? {} : { boundaries: optionalStrings(payload['boundaries']) }),
        ...(optionalText(payload['scenario']) === undefined ? {} : { scenario: optionalText(payload['scenario']) }),
        ...(optionalStrings(payload['catchphrases']) === undefined ? {} : { catchphrases: optionalStrings(payload['catchphrases']) }),
        ...(optionalStrings(payload['avoid']) === undefined ? {} : { avoid: optionalStrings(payload['avoid']) }),
        ...(optionalExamples(payload['examples']) === undefined ? {} : { examples: optionalExamples(payload['examples']) }),
        ...(optionalString(payload['tone']) === undefined ? {} : { tone: optionalString(payload['tone']) }),
        ...(optionalString(payload['notes']) === undefined ? {} : { notes: optionalString(payload['notes']) }),
        ...(optionalStrings(payload['quietTriggers']) === undefined ? {} : { quietTriggers: optionalStrings(payload['quietTriggers']) }),
        ...(optionalStrings(payload['stopTriggers']) === undefined ? {} : { stopTriggers: optionalStrings(payload['stopTriggers']) }),
      })
      return companionWire(companion, docs)
    }
    case 'companionPresets': {
      if (companion === undefined) return { available: false, items: [] }
      return { available: true, items: companion.presets() }
    }
    case 'companionApplyPreset': {
      if (companion === undefined) {
        throw new ServiceError(ERROR_CODES.internal, 'Companion 服务不可用，无法套用预设人格。')
      }
      const presetId = requireString(payload['presetId'], 'presetId')
      if (companion.presets().every((preset) => preset.id !== presetId)) {
        throw new ServiceError(ERROR_CODES.invalid, `未知的预设人格：${presetId}`)
      }
      return companionWire(companion, await companion.applyPreset(presetId))
    }
    case 'companionFillAnchors': {
      if (companion === undefined) {
        throw new ServiceError(ERROR_CODES.internal, 'Companion 服务不可用，无法补齐示例对话。')
      }
      const presetId = requireString(payload['presetId'], 'presetId')
      if (companion.presets().every((preset) => preset.id !== presetId)) {
        throw new ServiceError(ERROR_CODES.invalid, `未知的预设人格：${presetId}`)
      }
      return companionWire(companion, await companion.fillAnchors(presetId))
    }
    case 'personaTry': {
      if (companion === undefined) {
        throw new ServiceError(ERROR_CODES.internal, 'Companion 服务不可用，无法预览人格。')
      }
      const utterance = normalizeUtterance(payload['text'])
      if (utterance.length === 0) {
        throw new ServiceError(ERROR_CODES.invalid, '请先写一句要对它说的话。')
      }
      // Read from the saved documents, not from anything the request carries:
      // a preview must describe the persona that QQ would actually use.
      const docs = await companion.load()
      const preview = buildVoicePreview(docs)
      const base = {
        provider: null as string | null,
        model: null as string | null,
        systemPrompt: preview.systemPrompt,
        utterance,
        droppedLayers: preview.projection.dropped,
      }
      const adapter = getVoiceAdapter === undefined ? undefined : await getVoiceAdapter()
      if (adapter === undefined) {
        return { ...base, available: false, reason: '当前宿主没有接线模型访问，无法预览人格。', reply: null }
      }
      if (!adapter.available) {
        return { ...base, available: false, reason: adapter.reason ?? '模型访问不可用', reply: null }
      }
      const controller = new AbortController()
      try {
        const answer = await adapter.completeText(
          { system: preview.systemPrompt, user: utterance, maxOutputTokens: 400 },
          controller.signal,
        )
        const reply = sanitizeReply(answer.text)
        return {
          ...base,
          available: true,
          reason: reply.length === 0 ? '模型返回了空内容。' : null,
          reply: reply.length === 0 ? null : reply,
          provider: answer.provider,
          model: answer.model,
        }
      } catch (error) {
        // A provider failure is not a plugin failure: report it beside the
        // preview instead of turning the whole page into an error state.
        return {
          ...base,
          available: true,
          reason: error instanceof Error ? error.message : String(error),
          reply: null,
        }
      }
    }
    /* ----------------------- WP-6 cross-plugin management (life-agent@v1) --- */
    case 'reminderPolicy': {
      return await readReminderPolicy()
    }
    case 'reminderPolicyUpdate': {
      const reminders = getReminderService?.()
      if (reminders === undefined || typeof reminders.updatePolicy !== 'function') {
        throw new ServiceError(ERROR_CODES.unsupported, '提醒服务不支持投递策略。')
      }
      await reminders.updatePolicy(asRecord(payload))
      return await readReminderPolicy()
    }
    case 'stickerPolicy': {
      const resolved = resolveStickers()
      if ('reason' in resolved) {
        return {
          available: false,
          reason: resolved.reason,
          policy: { ...DEFAULT_STICKER_POLICY } satisfies StickerPolicyWire,
          state: { lastSentAt: null, sentLast24h: 0 },
        }
      }
      return await readStickerPolicy(resolved.surface)
    }
    case 'stickerPolicyUpdate': {
      const resolved = resolveStickers()
      if ('reason' in resolved) throw new ServiceError(ERROR_CODES.internal, resolved.reason)
      const surface = resolved.surface
      if (typeof surface.readPolicyFile !== 'function' || typeof surface.writePolicyFile !== 'function') {
        throw new ServiceError(ERROR_CODES.unsupported, '当前表情图库实现不支持发送策略。')
      }
      const current = asPolicyState(await surface.readPolicyFile())
      // Merge then clamp: a malformed payload can never write an unusable policy.
      const merged = normalizePolicy({
        ...current.policy,
        ...(typeof payload['minGapMinutes'] === 'number' ? { minGapMinutes: payload['minGapMinutes'] } : {}),
        ...(typeof payload['maxPer24h'] === 'number' ? { maxPer24h: payload['maxPer24h'] } : {}),
        ...(typeof payload['probability'] === 'number' ? { probability: payload['probability'] } : {}),
        ...(Array.isArray(payload['quietTags']) ? { quietTags: payload['quietTags'] } : {}),
      })
      await surface.writePolicyFile(merged, current.state)
      return await readStickerPolicy(surface)
    }
    case 'evolutionList': {
      const evolution = getEvolution?.()
      if (evolution === undefined) {
        return { available: false, reason: '人格进化服务未启用（vault 未就绪）。', items: [] }
      }
      const raw = await evolution.list()
      const rows: unknown[] = Array.isArray(raw) ? raw : []
      return {
        available: true,
        reason: null,
        items: rows
          .map((row) => toEvolutionWire(row))
          .filter((row): row is EvolutionWire => row !== null),
      }
    }
    case 'evolutionScan': {
      const evolution = getEvolution?.()
      if (evolution === undefined) throw new ServiceError(ERROR_CODES.internal, '人格进化服务未启用。')
      const raw = await evolution.scan()
      const rows: unknown[] = Array.isArray(raw) ? raw : []
      return {
        available: true,
        items: rows.map((row) => toEvolutionWire(row)).filter((row): row is EvolutionWire => row !== null),
      }
    }
    case 'evolutionApply': {
      const evolution = getEvolution?.()
      if (evolution === undefined) throw new ServiceError(ERROR_CODES.internal, '人格进化服务未启用。')
      const id = typeof payload['id'] === 'string' ? payload['id'] : ''
      if (id.length === 0) throw new ServiceError(ERROR_CODES.invalid, 'evolutionApply 需要 id。')
      const result = await evolution.apply(id)
      if (!result.ok) throw new ServiceError(ERROR_CODES.internal, result.reason ?? '应用建议失败。')
      return { id, applied: true }
    }
    case 'evolutionRevert': {
      const evolution = getEvolution?.()
      if (evolution === undefined) throw new ServiceError(ERROR_CODES.internal, '人格进化服务未启用。')
      const id = typeof payload['id'] === 'string' ? payload['id'] : ''
      if (id.length === 0) throw new ServiceError(ERROR_CODES.invalid, 'evolutionRevert 需要 id。')
      const result = await evolution.revert(id)
      if (!result.ok) throw new ServiceError(ERROR_CODES.internal, result.reason ?? '撤销失败。')
      return { id, reverted: true }
    }
    case 'evolutionDismiss': {
      const evolution = getEvolution?.()
      if (evolution === undefined) throw new ServiceError(ERROR_CODES.internal, '人格进化服务未启用。')
      const id = typeof payload['id'] === 'string' ? payload['id'] : ''
      if (id.length === 0) throw new ServiceError(ERROR_CODES.invalid, 'evolutionDismiss 需要 id。')
      return { id, dismissed: await evolution.dismiss(id) }
    }
    case 'stickerLibrary': {
      const resolved = resolveStickers()
      if ('reason' in resolved) {
        return { available: false, reason: resolved.reason, storagePath: null, total: 0, enabledCount: 0, rejected: 0, items: [] }
      }
      const catalog = resolved.surface
      // A fresh read on every page load: the QQ plugin may have imported while
      // this cache was cold, and the reverse is equally true.
      if (typeof catalog.load === 'function') await catalog.load().catch(() => undefined)
      const raw = catalog.list()
      const rows: unknown[] = Array.isArray(raw) ? raw : []
      const items: StickerWire[] = []
      for (const row of rows) {
        const wire = toStickerWire(row)
        if (wire !== null) items.push(wire)
      }
      // Newest first: the page shows what was just imported at the top.
      items.sort((a, b) => (a.addedAt === b.addedAt ? a.id.localeCompare(b.id) : a.addedAt < b.addedAt ? 1 : -1))
      return {
        available: true,
        reason: null,
        storagePath: typeof catalog.rootDir === 'string' ? catalog.rootDir : null,
        total: rows.length,
        enabledCount: items.filter((item) => item.enabled).length,
        rejected: rows.length - items.length,
        items,
        source: resolved.source,
      }
    }
    case 'stickerThumb': {
      const id = requireString(payload['id'], 'id')
      const resolved = resolveStickers()
      if ('reason' in resolved) return { available: false, dataUrl: null, reason: resolved.reason }
      const catalog = resolved.surface
      const root = typeof catalog.rootDir === 'string' ? catalog.rootDir : null
      if (root === null) return { available: false, dataUrl: null, reason: '图库目录尚未就绪。' }
      if (typeof catalog.get !== 'function') {
        return { available: false, dataUrl: null, reason: '当前图库不支持按 id 取图。' }
      }
      // Path safety: the catalogue stores a basename, never a path. Re-check it
      // anyway — a hand-edited catalog.json must not become a file-read gadget.
      const record = catalog.get(id) as { file?: unknown } | null | undefined
      const file = record === null || typeof record !== 'object' ? undefined : record.file
      if (typeof file !== 'string' || file.length === 0 || basename(file) !== file) {
        return { available: false, dataUrl: null, reason: '找不到这条表情。' }
      }
      const dot = file.lastIndexOf('.')
      const mime = dot < 0 ? undefined : THUMB_MIME[file.slice(dot + 1).toLowerCase()]
      if (mime === undefined) return { available: false, dataUrl: null, reason: '不支持的图片格式。' }
      const cacheKey = `${root}|${id}`
      const hit = THUMB_CACHE.get(cacheKey)
      if (hit !== undefined) return { available: true, dataUrl: hit, reason: null }
      try {
        const bytes = await readFile(join(root, file))
        if (bytes.length > MAX_THUMB_BYTES) {
          return { available: false, dataUrl: null, reason: '图片较大，未生成预览（发送不受影响）。' }
        }
        const dataUrl = `data:${mime};base64,${bytes.toString('base64')}`
        if (THUMB_CACHE.size >= THUMB_CACHE_LIMIT) {
          const oldest = THUMB_CACHE.keys().next().value
          if (typeof oldest === 'string') THUMB_CACHE.delete(oldest)
        }
        THUMB_CACHE.set(cacheKey, dataUrl)
        return { available: true, dataUrl, reason: null }
      } catch {
        return { available: false, dataUrl: null, reason: '图片文件读取失败。' }
      }
    }
    case 'stickerImport': {
      const resolved = resolveStickers()
      if ('reason' in resolved) throw new ServiceError(ERROR_CODES.internal, resolved.reason)
      const catalog = resolved.surface
      if (typeof catalog.importBytes !== 'function') {
        throw new ServiceError(ERROR_CODES.internal, '当前表情图库实现不支持导入（缺少 importBytes 接口）。')
      }
      const fileName = requireString(payload['fileName'], 'fileName')
      const encoded = requireString(payload['dataBase64'], 'dataBase64')
      if (encoded.length > MAX_STICKER_BASE64) {
        throw new ServiceError(ERROR_CODES.invalid, `图片编码后超过上限（${String(MAX_STICKER_BASE64)} 字符）。`)
      }
      const bytes = Buffer.from(encoded, 'base64')
      if (bytes.length === 0) throw new ServiceError(ERROR_CODES.invalid, '图片内容为空。')
      if (bytes.length > MAX_STICKER_BYTES) {
        throw new ServiceError(ERROR_CODES.invalid, `图片超过 ${String(MAX_STICKER_BYTES)} 字节上限。`)
      }
      const rawOutcome = await catalog.importBytes(bytes, fileName, {
        ...(optionalString(payload['description']) === undefined
          ? {} : { description: optionalString(payload['description']) }),
        ...(optionalStrings(payload['tags']) === undefined ? {} : { tags: optionalStrings(payload['tags']) }),
        // Provenance for the tray badge: this path is always a hand import.
        source: 'import',
      })
      return normalizeImportOutcome(rawOutcome)
    }
    case 'stickerUpdate': {
      const resolved = resolveStickers()
      if ('reason' in resolved) throw new ServiceError(ERROR_CODES.internal, resolved.reason)
      const catalog = resolved.surface
      // Single id only — there is no bulk enable/disable endpoint (§八.2).
      const id = requireString(payload['id'], 'id')
      const hasEnabled = typeof payload['enabled'] === 'boolean'
      const hasFavorite = typeof payload['favorite'] === 'boolean'
      const hasDescription = typeof payload['description'] === 'string'
      const hasTags = Array.isArray(payload['tags'])
      if (!hasEnabled && !hasFavorite && !hasDescription && !hasTags) {
        throw new ServiceError(ERROR_CODES.invalid, '至少需要提供 enabled / favorite / description / tags 之一。')
      }
      let changed = false
      if (hasEnabled) changed = (await catalog.setEnabled(id, payload['enabled'] === true)) === true || changed
      if (hasFavorite) changed = (await catalog.setFavorite(id, payload['favorite'] === true)) === true || changed
      if (hasDescription || hasTags) {
        // The bridge to the QQ plugin only exposes flags; say so instead of
        // silently accepting an edit that would never be persisted.
        if (catalog.setMeta === undefined) {
          throw new ServiceError(
            ERROR_CODES.invalid,
            '当前表情库由 QQ 插件提供，暂不支持改写描述与标签；请改用记忆库自带的表情目录。',
          )
        }
        const meta: { description?: string; tags?: string[] } = {}
        if (hasDescription) meta.description = String(payload['description'])
        if (hasTags) meta.tags = (payload['tags'] as unknown[]).map(String)
        changed = (await catalog.setMeta(id, meta)) === true || changed
      }
      return { id, changed }
    }
    case 'stickerDelete': {
      const resolved = resolveStickers()
      if ('reason' in resolved) throw new ServiceError(ERROR_CODES.internal, resolved.reason)
      const catalog = resolved.surface
      if (payload['confirm'] !== true) {
        throw new ServiceError(ERROR_CODES.invalid, '删除表情需要二次确认；请求中未携带确认标记。')
      }
      const id = requireString(payload['id'], 'id')
      const removed = (await catalog.remove(id)) === true
      return { id, removed }
    }
    case 'reminderList': {
      const resolved = resolveReminders()
      if ('reason' in resolved) {
        return { available: false, reason: resolved.reason, store: null, items: [], queueSize: 0, delivery: null }
      }
      const reminders = resolved.surface
      const raw = await reminders.list()
      const rows: unknown[] = Array.isArray(raw) ? raw : []
      const items: ReminderWire[] = []
      for (const row of rows) {
        const wire = toReminderWire(row)
        if (wire !== null) items.push(wire)
      }
      items.sort((a, b) => (a.dueAt === b.dueAt ? a.id.localeCompare(b.id) : a.dueAt < b.dueAt ? -1 : 1))
      // The passive window and the deferred queue only exist inside the QQ
      // runtime. When it is absent the page still lists rows, it just has no
      // live delivery state to show.
      const life = getLifeAgent?.()
      const runtime = life?.management?.reminders
      // `store` describes where the rows actually live, not who served them:
      // the plugin bridge can itself be vault-backed (its `storeKind`).
      const pluginKind = life?.management?.storeKind
      const store = resolved.source === 'vault'
        ? 'vault' as const
        : pluginKind === 'vault' || pluginKind === 'plugin' ? pluginKind : null
      return {
        available: true,
        reason: null,
        store,
        items,
        queueSize: typeof runtime?.queueSize === 'number' && Number.isFinite(runtime.queueSize)
          ? runtime.queueSize : 0,
        delivery: normalizeDeliveryStatus(runtime?.deliveryStatus),
      }
    }
    case 'reminderCreate': {
      const resolved = resolveReminders()
      if ('reason' in resolved) throw new ServiceError(ERROR_CODES.internal, resolved.reason)
      const reminders = resolved.surface
      const title = requireString(payload['title'], 'title')
      if (title.length > 200) throw new ServiceError(ERROR_CODES.invalid, '提醒标题不得超过 200 个字符。')
      const dueAt = requireString(payload['dueAt'], 'dueAt')
      if (Number.isNaN(Date.parse(dueAt))) {
        throw new ServiceError(ERROR_CODES.invalid, '字段 dueAt 必须是合法的 ISO 时间。')
      }
      const repeat = payload['repeat']
      if (repeat !== undefined && repeat !== null) {
        if (typeof repeat !== 'object') throw new ServiceError(ERROR_CODES.invalid, '字段 repeat 必须是对象或 null。')
        const rep = repeat as Record<string, unknown>
        const unit = rep['unit']
        const interval = rep['interval']
        if (typeof unit !== 'string' || !(REPEAT_UNITS as readonly string[]).includes(unit)) {
          throw new ServiceError(ERROR_CODES.invalid, '重复单位必须是 day / week / month。')
        }
        if (typeof interval !== 'number' || !Number.isInteger(interval) || interval < 1 || interval > 365) {
          throw new ServiceError(ERROR_CODES.invalid, '重复间隔必须是 1..365 的整数。')
        }
      }
      const created = await reminders.create({
        title,
        ...(optionalString(payload['note']) === undefined ? {} : { note: optionalString(payload['note']) }),
        dueAt,
        repeat: repeat === undefined || repeat === null
          ? null
          : {
            unit: (repeat as Record<string, unknown>)['unit'] as 'day' | 'week' | 'month',
            interval: (repeat as Record<string, unknown>)['interval'] as number,
          },
      })
      const wire = toReminderWire(created)
      if (wire === null) throw new ServiceError(ERROR_CODES.internal, '提醒已写入，但返回结构无法校验。')
      return wire
    }
    case 'reminderCancel': {
      const resolved = resolveReminders()
      if ('reason' in resolved) throw new ServiceError(ERROR_CODES.internal, resolved.reason)
      const reminders = resolved.surface
      const id = requireString(payload['id'], 'id')
      return { id, changed: (await reminders.cancel(id)) === true }
    }
    case 'reminderComplete': {
      const resolved = resolveReminders()
      if ('reason' in resolved) throw new ServiceError(ERROR_CODES.internal, resolved.reason)
      const reminders = resolved.surface
      const id = requireString(payload['id'], 'id')
      const result = await reminders.complete(id)
      if (result === null || typeof result !== 'object') {
        throw new ServiceError(ERROR_CODES.notFound, `未找到提醒：${id}`)
      }
      const next = (result as Record<string, unknown>)['next']
      const nextWire = toReminderWire(next)
      return { id, nextId: nextWire === null ? null : nextWire.id }
    }
    case 'reminderReschedule': {
      const resolved = resolveReminders()
      if ('reason' in resolved) throw new ServiceError(ERROR_CODES.internal, resolved.reason)
      const reminders = resolved.surface
      const id = requireString(payload['id'], 'id')
      const dueAt = requireString(payload['dueAt'], 'dueAt')
      if (Number.isNaN(Date.parse(dueAt))) {
        throw new ServiceError(ERROR_CODES.invalid, '字段 dueAt 必须是合法的 ISO 时间。')
      }
      const updated = await reminders.reschedule(id, dueAt)
      if (updated === null) throw new ServiceError(ERROR_CODES.notFound, `未找到提醒：${id}`)
      const wire = toReminderWire(updated)
      if (wire === null) throw new ServiceError(ERROR_CODES.internal, '提醒已更新，但返回结构无法校验。')
      return wire
    }
    default:
      throw new ServiceError(ERROR_CODES.notFound, `未知的接口方法：${method}`)
  }
}
