/**
 * Client↔host RPC over the DSH web server.
 *
 * DSH offers two client↔host channels: the generated, server-owned *typert*
 * remote namespace system, and a plugin's own routes on `ctx.webServer`. A
 * third-party plugin cannot add a typert namespace without editing
 * `@deepseek-ai/dsh-api-remotes`, so this plugin uses its own routes — the same
 * approach both installed reference plugins take.
 *
 * Security: the route is fenced in `routes-security.ts`. The `Host` header must
 * name a loopback or trusted authority, a `cross-site` fetch is refused, and a
 * present `Origin` must match the host (the desktop shell's `dsh-app://app`
 * origin is admitted explicitly). Without this, any page the user visits could
 * read and rewrite their memory vault.
 *
 * Companion/persona/evolution/sticker/reminder handlers live in
 * `routes-companion.ts`, and peer-plugin wire contracts live in `routes-wire.ts`.
 *
 * @module dsh-longterm-memory/host/dsh/routes
 */

import type { IncomingMessage, ServerResponse } from 'node:http'
import { clampTraceLimit } from '../../shared/recall-trace.js'
import type { MemoryVisibility } from '../../shared/types.js'
import {
  ERROR_CODES,
  ROUTE_PREFIX,
  type OwnerPairCodeWire,
  type RpcMethod,
} from '../../shared/protocol.js'
import type { CompanionService } from '../companion/service.js'
import type { MemoryService } from '../core/service.js'
import { ServiceError, validateMergeRequest, validateSaveRequest, validateSettingsPatch } from '../core/service.js'
import { createDshLlmAdapter, type DshLlmAdapter } from './llm.js'
import { dispatchCompanionMethod, isCompanionMethod } from './routes-companion.js'
import {
  asRecord,
  describeError,
  extractMethod,
  header,
  isJsonContentType,
  isRecord,
  isTrustedRequest,
  optionalString,
  readBody,
  requireString,
  writeJson,
} from './routes-security.js'
import {
  markdownFiles,
  ownerStatusFrom,
  type EvolutionServiceLike,
  type LifeAgentLike,
  type QqbotContextLike,
  type ReminderServiceLike,
  type StickerLibraryLike,
} from './routes-wire.js'

export type {
  EvolutionServiceLike,
  LifeAgentLike,
  QqbotContextLike,
  ReminderServiceLike,
  StickerLibraryLike,
} from './routes-wire.js'

/** The subset of the DSH web-server service this plugin uses. */
export interface WebServerLike {
  register: (route: {
    kind: 'prefix' | 'exact'
    path: string
    handler: (request: IncomingMessage, response: ServerResponse) => unknown
  }) => unknown
}

export interface WebRuntimeLike {
  trustedHosts?: readonly string[]
}

export interface RouteResult {
  installed: boolean
  note?: string
}

/**
 * Register the plugin's API route.
 *
 * @returns whether the route is live, plus the reason when it is not, so the
 *   management page can say exactly why it cannot reach the host.
 */
export function installRoutes(
  ctx: {
    get: (name: string) => unknown
    effect: (fn: () => unknown, label?: string) => unknown
    logger?: { warn: (message: string, ...rest: unknown[]) => void }
  },
  service: MemoryService,
  prefix: string = ROUTE_PREFIX,
  companion?: CompanionService,
): RouteResult {
  const webServer = ctx.get('webServer') as WebServerLike | undefined
  if (webServer === undefined || typeof webServer.register !== 'function') {
    return {
      installed: false,
      note: '宿主未提供 ctx.webServer（例如无界面或纯终端 profile），管理页面无法取得数据。宿主端功能仍然可用。',
    }
  }
  const webRuntime = ctx.get('webRuntime') as WebRuntimeLike | undefined
  const trustedHosts = Array.isArray(webRuntime?.trustedHosts) ? webRuntime.trustedHosts : []
  const fence = (request: IncomingMessage): boolean => isTrustedRequest(request, trustedHosts)
  const getQqContext = (): QqbotContextLike | undefined => {
    try {
      return ctx.get('qqbotContext') as QqbotContextLike | undefined
    } catch {
      return undefined
    }
  }
  // 微信桥接的身份服务。与 QQ 并列存在、互不影响；缺失时页面如实显示「不可用」。
  const getWechatContext = (): QqbotContextLike | undefined => {
    try {
      return ctx.get('wechatbotContext') as QqbotContextLike | undefined
    } catch {
      return undefined
    }
  }
  // Resolved per request, never at install time: the QQ plugin may load after
  // this one, and a Host restart must not require re-installing the route.
  const getLifeAgent = (): LifeAgentLike | undefined => {
    try {
      return ctx.get('lifeAgent') as LifeAgentLike | undefined
    } catch {
      return undefined
    }
  }
  // Vault-owned stores, resolved per request like the QQ bridge. They are the
  // primary source for the PC page: the page must work on an install where the
  // QQ plugin is absent, and the plugin reads the same files when it is present.
  const getStickerLibrary = (): StickerLibraryLike | undefined => {
    try {
      return ctx.get('stickerLibrary') as StickerLibraryLike | undefined
    } catch {
      return undefined
    }
  }
  const getReminderService = (): ReminderServiceLike | undefined => {
    try {
      return ctx.get('reminderService') as ReminderServiceLike | undefined
    } catch {
      return undefined
    }
  }
  // Persona-evolution queue. Absent on a host that never built it (or on an
  // older build), in which case the persona pane hides the section entirely.
  const getEvolution = (): EvolutionServiceLike | undefined => {
    try {
      return ctx.get('evolutionService') as EvolutionServiceLike | undefined
    } catch {
      return undefined
    }
  }

  /*
   * The persona preview gets its own adapter, created on first use.
   *
   * Deliberately not shared with extraction: extraction is gated by a settings
   * toggle the user turned on, while the preview is an explicit button. Sharing
   * one instance would make the preview unavailable whenever extraction happens
   * to be off, which is the common case.
   */
  let voiceAdapter: DshLlmAdapter | undefined
  const getVoiceAdapter = async (): Promise<DshLlmAdapter> => {
    if (voiceAdapter === undefined) {
      voiceAdapter = createDshLlmAdapter(ctx, { timeoutMs: 45_000, maxOutputTokens: 500 })
    }
    await voiceAdapter.init()
    return voiceAdapter
  }

  try {
    ctx.effect(
      () =>
        webServer.register({
          kind: 'prefix',
          path: prefix,
          handler: async (request, response) => {
            if (!fence(request)) {
              writeJson(response, 403, {
                ok: false,
                error: { code: ERROR_CODES.forbidden, message: '请求来源未通过信任校验，已拒绝。' },
              })
              return
            }
            if (request.method !== 'POST') {
              writeJson(response, 405, {
                ok: false,
                error: { code: ERROR_CODES.invalid, message: '仅支持 POST。' },
              })
              return
            }
            if (!isJsonContentType(header(request, 'content-type'))) {
              writeJson(response, 415, {
                ok: false,
                error: { code: ERROR_CODES.invalid, message: 'Content-Type 必须是 application/json。' },
              })
              return
            }
            const method = extractMethod(request.url ?? '/', prefix)
            if (method === null) {
              writeJson(response, 404, {
                ok: false,
                error: { code: ERROR_CODES.notFound, message: '未知的接口方法。' },
              })
              return
            }
            let payload: unknown
            try {
              const body = await readBody(request)
              payload = body.length === 0 ? {} : (JSON.parse(body) as unknown)
            } catch (error) {
              writeJson(response, 400, {
                ok: false,
                error: { code: ERROR_CODES.invalid, message: `请求体不是合法 JSON：${describeError(error)}` },
              })
              return
            }
            try {
              const data = await dispatch(
                service, method, asRecord(payload), getQqContext, companion, getLifeAgent,
                getStickerLibrary, getReminderService, getVoiceAdapter, getEvolution, getWechatContext,
              )
              writeJson(response, 200, { ok: true, data })
            } catch (error) {
              const code = error instanceof ServiceError ? error.code : ERROR_CODES.internal
              const message = describeError(error)
              const status = code === ERROR_CODES.forbidden ? 403 : code === ERROR_CODES.notFound ? 404 : 200
              ctx.logger?.warn('dsh-longterm-memory: RPC %s failed: %s', method, message)
              writeJson(response, status, {
                ok: false,
                error: {
                  code,
                  message,
                  ...(error instanceof ServiceError && error.detail !== undefined ? { detail: error.detail } : {}),
                },
              })
            }
          },
        }),
      'dsh-longterm-memory: /api routes',
    )
    return { installed: true }
  } catch (error) {
    return { installed: false, note: `注册接口路由失败：${describeError(error)}` }
  }
}

/** Runtime shape gate for `addCandidate` (the service slices/uses these fields). */
function validateCandidatePayload(payload: Record<string, unknown>): void {
  if (typeof payload['title'] !== 'string' || payload['title'].trim().length === 0) {
    throw new ServiceError(ERROR_CODES.invalid, '候选标题必须是非空字符串。')
  }
  if (typeof payload['summary'] !== 'string') throw new ServiceError(ERROR_CODES.invalid, '候选正文必须是字符串。')
  if (payload['tags'] !== undefined && (!Array.isArray(payload['tags']) || payload['tags'].some((tag) => typeof tag !== 'string'))) {
    throw new ServiceError(ERROR_CODES.invalid, '候选标签必须是字符串数组。')
  }
  if (payload['importance'] !== undefined && !Number.isFinite(payload['importance'])) {
    throw new ServiceError(ERROR_CODES.invalid, '重要程度必须是数字。')
  }
  if (payload['project'] !== undefined && typeof payload['project'] !== 'string') {
    throw new ServiceError(ERROR_CODES.invalid, '项目作用域必须是字符串。')
  }
}

/** Route one RPC method to the service. */
export async function dispatch(
  service: MemoryService,
  method: string,
  payload: Record<string, unknown>,
  getQqContext?: () => QqbotContextLike | undefined,
  companion?: CompanionService,
  getLifeAgent?: () => LifeAgentLike | undefined,
  getStickerLibrary?: () => StickerLibraryLike | undefined,
  getReminderService?: () => ReminderServiceLike | undefined,
  /**
   * Lazy model adapter for the persona preview.
   *
   * Passed as a thunk, not an instance: the route must stay installable in a
   * test or a headless profile where `ctx.llm` does not exist, and the adapter
   * must only be constructed when someone actually presses the button.
   */
  getVoiceAdapter?: () => Promise<DshLlmAdapter>,
  /** Persona-evolution queue; absent on a host that never constructed it. */
  getEvolution?: () => EvolutionServiceLike | undefined,
  /**
   * 微信桥接的绑定服务（与 qqbotContext 同形）。
   *
   * 单独一个参数而不是合并进 getQqContext：两个通道的绑定互相独立，
   * 混用会让「解绑 QQ」意外影响微信。
   */
  getWechatContext?: () => QqbotContextLike | undefined,
): Promise<unknown> {
  if (isCompanionMethod(method)) {
    return dispatchCompanionMethod(method, payload, {
      companion,
      getLifeAgent,
      getStickerLibrary,
      getReminderService,
      getVoiceAdapter,
      getEvolution,
    })
  }

  /**
   * 当前用于配对 / 解绑的绑定服务。
   *
   * 先 QQ 后微信：同一时刻只操作一个绑定，页面展示的就是宿主实际提供的那一个。
   * 两个都不可用时返回 undefined，由调用方给出「服务不可用」的诚实文案。
   */
  const bindingProvider = (): { service: QqbotContextLike; channel: 'qq' | 'wechat' } | undefined => {
    const qq = getQqContext?.()
    if (qq !== undefined && qq !== null && typeof qq.getStatus === 'function') return { service: qq, channel: 'qq' }
    const wechat = getWechatContext?.()
    if (wechat !== undefined && wechat !== null && typeof wechat.getStatus === 'function') {
      return { service: wechat, channel: 'wechat' }
    }
    return undefined
  }

  switch (method as RpcMethod) {
    case 'status':
      return service.status()
    case 'discover':
      return service.getDiscovery(true)
    case 'initialize':
      return service.initialize(optionalString(payload['path']))
    case 'chooseVault':
      return service.chooseVault(requireString(payload['path'], 'path'))
    case 'overview':
      return service.overview()
    case 'exportBackup':
      return service.exportBackup()
    case 'importBackup':
      return service.previewBackupImport(requireString(payload['payload'], 'payload'))
    case 'importBackupCommit':
      return service.commitBackupImport(requireString(payload['payload'], 'payload'))
    case 'previewMarkdownImport':
      return service.previewMarkdownImport({
        files: markdownFiles(payload['files']),
        ...(optionalString(payload['project']) === undefined ? {} : { project: optionalString(payload['project']) }),
        ...(optionalString(payload['type']) === undefined ? {} : { type: optionalString(payload['type']) as never }),
      })
    case 'commitMarkdownImport':
      return service.commitMarkdownImport({
        files: markdownFiles(payload['files']),
        ...(optionalString(payload['project']) === undefined ? {} : { project: optionalString(payload['project']) }),
        ...(optionalString(payload['type']) === undefined ? {} : { type: optionalString(payload['type']) as never }),
        ...(payload['duplicatePolicy'] === 'skip' || payload['duplicatePolicy'] === 'update-inbox'
          ? { duplicatePolicy: payload['duplicatePolicy'] }
          : {}),
      })
    case 'search':
      return service.search({
        ...(optionalString(payload['text']) === undefined ? {} : { text: optionalString(payload['text']) }),
        ...(isRecord(payload['filters']) ? { filters: payload['filters'] as never } : {}),
        ...(typeof payload['limit'] === 'number' ? { limit: payload['limit'] } : {}),
        ...(typeof payload['includeNonCurrent'] === 'boolean' ? { includeNonCurrent: payload['includeNonCurrent'] } : {}),
      })
    case 'get':
      return service.get(requireString(payload['id'], 'id'))
    case 'links':
      return service.links()
    case 'relink':
      return service.relink()
    case 'readRaw':
      return service.readRaw(requireString(payload['id'], 'id'))
    case 'writeRaw':
      return service.writeRaw(
        requireString(payload['id'], 'id'),
        requireString(payload['content'], 'content', true),
        requireString(payload['expectedChecksum'], 'expectedChecksum'),
      )
    case 'save':
      validateSaveRequest(payload as unknown as Parameters<typeof validateSaveRequest>[0])
      return service.save(payload as unknown as Parameters<MemoryService['save']>[0])
    case 'confirm':
      // `shared` is only reachable through an explicit review decision from the
      // management UI. MemoryService.confirm validates the enum and keeps the
      // candidate's conservative scope when it is omitted.
      return service.confirm(
        requireString(payload['id'], 'id'),
        optionalString(payload['reason']) ?? '用户确认该记忆有效',
        optionalString(payload['visibility']) as MemoryVisibility | undefined,
      )
    case 'reject':
      return service.reject(
        requireString(payload['id'], 'id'),
        optionalString(payload['reason']) ?? '用户拒绝该候选记忆',
        payload['keepFile'] === true,
      )
    case 'setStatus':
      return service.setStatus(
        requireString(payload['id'], 'id'),
        requireString(payload['status'], 'status') as Parameters<MemoryService['setStatus']>[1],
        optionalString(payload['reason']),
      )
    case 'setPinned':
      return service.setPinned(requireString(payload['id'], 'id'), payload['pinned'] === true)
    case 'delete':
      if (payload['confirm'] !== true) {
        throw new ServiceError(ERROR_CODES.invalid, '删除需要二次确认；请求中未携带确认标记。')
      }
      return service.remove(requireString(payload['id'], 'id'), true)
    case 'merge':
      validateMergeRequest(payload as unknown as Parameters<typeof validateMergeRequest>[0])
      return service.merge(payload as unknown as Parameters<MemoryService['merge']>[0])
    case 'resolveConflict':
      return service.resolveConflict(
        requireString(payload['id'], 'id'),
        (optionalString(payload['strategy']) ?? 'keep') as 'keep' | 'merge' | 'both',
        Array.isArray(payload['otherIds']) ? payload['otherIds'].filter((value): value is string => typeof value === 'string') : [],
        optionalString(payload['reason']),
      )
    case 'rebuildIndex':
      return service.rebuildIndex()
    case 'syncIndex':
      return service.syncIndex()
    case 'history': {
      const id = optionalString(payload['id'])
      const limit = typeof payload['limit'] === 'number' ? payload['limit'] : 100
      return {
        entries: await service.history(id, limit),
        changeSets: await service.journalChangeSets(id, limit),
      }
    }
    case 'candidates':
      return { candidates: service.listCandidates() }
    case 'addCandidate':
      validateCandidatePayload(payload)
      return service.addCandidate(payload as unknown as Parameters<MemoryService['addCandidate']>[0])
    case 'openVault':
      return service.openVault(optionalString(payload['target']))
    case 'getSettings':
      return service.getSettings()
    case 'setSettings':
      validateSettingsPatch(payload as unknown as Parameters<typeof validateSettingsPatch>[0])
      return service.setSettings(payload as unknown as Parameters<MemoryService['setSettings']>[0])
    case 'previewRecall':
      return service.previewRecallAsync(
        optionalString(payload['query']) ?? '',
        typeof payload['limit'] === 'number' ? payload['limit'] : undefined,
        {
          ...(payload['mode'] === 'explicit' || payload['mode'] === 'injection' ? { mode: payload['mode'] } : {}),
          ...(payload['strategy'] === 'legacy' || payload['strategy'] === 'hybrid' ? { strategy: payload['strategy'] } : {}),
        },
      )
    case 'recallTraceList':
      // Only a count crosses the wire: a client can never ask for another
      // session's trace, and the buffer is bounded to 20 in the service.
      return { traces: service.recentRecallTraces(clampTraceLimit(payload['limit'])) }
    case 'previewStanding':
      return service.previewStandingSection()
    case 'gitSyncStatus':
      return service.gitSyncStatus()
    case 'gitSyncRun':
      return service.gitSyncRun()
    case 'qqLinkage':
      return service.qqLinkageReport()
    case 'setQqLinkage':
      return service.setQqLinkage(asRecord(payload['config']) as Parameters<MemoryService['setQqLinkage']>[0])
    case 'ownerBindingStatus': {
      const provider = bindingProvider()
      return ownerStatusFrom(provider?.service, provider?.channel ?? 'qq')
    }
    case 'ownerBindingCreatePairCode': {
      const provider = bindingProvider()
      const qq = provider?.service
      if (!qq || typeof qq.createPairCode !== 'function') {
        const result: OwnerPairCodeWire = {
          available: false,
          code: null,
          expiresAt: null,
          ttlMs: 0,
          error: '绑定服务不可用：请确认 QQ 插件（dsh-qqbot-merge）或微信桥接插件已加载。',
        }
        return result
      }
      try {
        const issued = qq.createPairCode()
        const result: OwnerPairCodeWire = {
          available: true,
          code: issued.code,
          expiresAt: issued.expiresAt,
          ttlMs: issued.ttlMs,
        }
        return result
      } catch (error) {
        const result: OwnerPairCodeWire = {
          available: true,
          code: null,
          expiresAt: null,
          ttlMs: 0,
          error: describeError(error),
        }
        return result
      }
    }
    case 'ownerBindingUnbind': {
      const provider = bindingProvider()
      const qq = provider?.service
      if (!qq || typeof qq.unbind !== 'function') {
        return ownerStatusFrom(undefined)
      }
      const after = qq.unbind() as { persisted?: boolean }
      if (after && after.persisted === false) {
        throw new ServiceError(ERROR_CODES.internal, '解绑未能写入配置，绑定关系未更改。')
      }
      return ownerStatusFrom(qq, provider?.channel ?? 'qq')
    }
    case 'visibilityReview':
      return service.visibilityReview()
    case 'setVisibility':
      // Single id only. There is intentionally no bulk endpoint: the migration
      // wizard must confirm every historical memory one at a time (§六).
      return service.setVisibility(
        requireString(payload['id'], 'id'),
        payload['visibility'] as MemoryVisibility,
        optionalString(payload['reason']) ?? undefined,
      )
    default:
      throw new ServiceError(ERROR_CODES.notFound, `未知的接口方法：${method}`)
  }
}
