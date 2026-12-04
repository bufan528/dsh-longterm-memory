/**
 * 统一 Owner-aware Memory Access 入口（WP-2A / R1 fail-closed）。
 *
 * tools / standing / per-step / turn 写回共用同一套
 * classify → decide 逻辑，避免复制导致语义漂移。
 *
 * **WP-2A-R1 契约：**
 * - 对存在 agent/session 的模型路径，**始终返回 OwnerAccessDecision**（不返回 null 跳过）。
 * - `allowed=false` = fail-closed 拒绝；仅 `trusted-pc` 正向证据或已绑定 QQ C2C 为 true。
 * - 服务缺失、sessionId 缺失、注册表失败、未登记会话 → 一律 DENY。
 * - 不存在「非 QQ → 跳过门禁」分支。
 *
 * @module dsh-longterm-memory/host/owner-gate
 */
import {
  classifySessionProvenance,
  decideByProvenance,
  type OwnerAccessDecision,
  type OwnerSourceView,
} from '../shared/owner-access.js'

/**
 * 聊天通道身份服务的最小消费面。
 *
 * QQ 的 `qqbotContext@v1` 与微信桥接的身份服务共用这个形状：本插件只依赖
 * 「某个会话的实时来源」，不依赖对方怎么实现绑定。字段全部当不可信数据校验。
 */
export interface QqbotContextGateLike {
  getContext(sessionId: string): {
    platform: string
    conversationType: string
    isPrivate: boolean
    ownerId: string | null
    identified: boolean
  } | null
  /** 会话是否曾被该通道插件登记。缺省视为 false（未登记 ≠ 可信 PC）。 */
  isKnownQqSession?(sessionId: string): boolean
  /** 与 `isKnownQqSession` 等价的通道中立名字；两者任一返回 true 即视为已登记。 */
  isKnownSession?(sessionId: string): boolean
  /** KnownSessionRegistry 是否健康。缺省 true；false 时即使未登记也 DENY。 */
  isRegistryHealthy?(): boolean
}

export interface OwnerGateInput {
  sessionId: string | null | undefined
  explicitSessionId?: string | null
  /**
   * 调用方按会话标记判定的通道（`qq` / `wechat` / `trusted` / `unidentified`）。
   *
   * 真实的微信 bot 插件都不注册按会话的身份服务，因此这里允许调用方把「标记判定」
   * 带进门禁；是否采信由 {@link OwnerGateOptions.trustMarkerChannels} 决定，
   * 默认不采信（fail-closed）。
   */
  channelHint?: string | null
  /** Optional Host MessageSource (plugin-user) for provenance verify before identity gate. */
  hostSource?: { kind?: string; requestId?: string; producer?: { package?: string }; category?: string; attestation?: string } | null
  hostMessageId?: string
  hostText?: string
}

export interface OwnerGateOptions {
  /**
   * WP-NEXT-01E: QQ personal memory read/write stays OFF until WP-NEXT-01F.
   * Unit tests that omit this option keep historical ALLOW behavior for bound C2C.
   */
  qqPersonalMemory?: boolean
  /**
   * 显式「本机信任」模式（默认关闭，fail-closed 不变）。
   *
   * 单人本机场景下，桌面会话拿不到任何 live 来源（qqbotContext 只认识 QQ 会话），
   * 而宿主虽然会为桌面消息登记 desktop-owner 凭据（`verifyDesktop`），那份凭据是
   * **按消息**的，常驻注入这条读路径拿不到 messageId，因此无法据此放行。
   *
   * 打开后，只有「没有 live 来源、且不属于任何已知 QQ 会话、且 QQ 注册表健康」
   * 的会话才按本机会话放行。以下三类**始终**拒绝，开关不覆盖：
   *  - 已知 QQ 会话但 live 来源消失（qq-missing，异常而非本机）；
   *  - 注册表读取失败（unknown 里可能藏着 QQ 会话）；
   *  - live 来源存在但平台不可识别（是我们不理解的通道，不是「没有通道」）。
   */
  trustLocalSessions?: boolean
  /**
   * 微信桥接的身份服务（与 qqbotContext 同形）。
   *
   * 单独一个 provider 而不是要求桥接注册成 qqbotContext：两个通道的绑定状态
   * 互相独立，混用一个服务会让「解绑 QQ」意外影响微信。
   */
  getWechatContextService?: () => QqbotContextGateLike | undefined
  /**
   * 允许「仅凭标记」放行的通道（默认空 = 不信任任何标记）。
   *
   * 由调用方从实时配置读取：只有用户显式打开 `wechat.trustMarkersAsOwner` 时，
   * 这里才会包含 `wechat`。它只补「没有 live 来源、也没有登记记录」这一格，
   * 任何相反证据（live 来源、已知会话、注册表异常）仍然拒绝。
   */
  trustMarkerChannels?: () => readonly string[]
  /** Host ingress for provenance verify when hostSource is plugin-user. */
  getIngress?: () => {
    verify?: (input: {
      messageId: string
      sessionId: string
      text: string
      source: unknown
    }) => { ok: boolean; reason: string }
  } | undefined
}

function deny(reason: string): OwnerAccessDecision {
  return { allowed: false, reason, ownerId: null, channel: 'unknown' }
}

/** 本机信任模式放行：ownerId 为 null（本机会话没有聊天账号身份）。 */
function allowLocal(reason: string): OwnerAccessDecision {
  return { allowed: true, reason, ownerId: null, channel: 'desktop' }
}

/**
 * 按通道标记信任放行：ownerId 为 null（我们没有账号级身份，只有用户声明的标记）。
 *
 * 可见范围仍收窄到该通道自己的 `*-private`，不会因此看到别的通道或桌面的私有记忆。
 */
function allowChannel(channel: 'qq' | 'wechat', reason: string): OwnerAccessDecision {
  return { allowed: true, reason, ownerId: null, channel }
}

/** 解析一个可选的服务访问器；缺失或抛错都按「没有该服务」处理。 */
function safeService(getter: (() => QqbotContextGateLike | undefined) | undefined): QqbotContextGateLike | undefined {
  if (typeof getter !== 'function') return undefined
  try {
    return getter()
  } catch {
    return undefined
  }
}

/**
 * 构建绑定到 ctx 的 Owner 门禁。
 *
 * @param getContextService - 每次调用时解析 qqbotContext（可热插拔）
 * @returns 始终给出 ALLOW/DENY 决策，**不**用 null 表示放行。
 */
export function createOwnerGate(
  getContextService: () => QqbotContextGateLike | undefined,
  options?: OwnerGateOptions,
) {
  const qqPersonalMemory = options?.qqPersonalMemory !== false
  const getIngress = options?.getIngress
  const trustLocal = options?.trustLocalSessions === true
  const trustMarkerChannels = options?.trustMarkerChannels
  return function ownerGate(input: OwnerGateInput): OwnerAccessDecision {
    try {
      const sessionId = input.sessionId ?? input.explicitSessionId ?? null
      // 两个通道的 provider 都可能存在；顺序只是「先问 QQ」，不表示优先级语义。
      const providers = [safeService(getContextService), safeService(options?.getWechatContextService)].filter(
        (service): service is QqbotContextGateLike =>
          service !== undefined && service !== null && typeof service.getContext === 'function',
      )

      // Host Provenance BEFORE identity gate when plugin-user source is present.
      if (input.hostSource && input.hostSource.kind === 'plugin-user') {
        const ingress = getIngress?.()
        if (!ingress || typeof ingress.verify !== 'function') {
          return deny('host provenance verify unavailable，拒绝个人记忆访问')
        }
        const v = ingress.verify({
          messageId: input.hostMessageId ?? '',
          sessionId: sessionId ?? '',
          text: input.hostText ?? '',
          source: input.hostSource,
        })
        if (!v.ok) {
          return deny(`host provenance failed: ${v.reason}`)
        }
      }

      const channelHint =
        typeof input.channelHint === 'string' && input.channelHint.length > 0 ? input.channelHint : null
      const markerTrusted =
        channelHint !== null &&
        (trustMarkerChannels?.() ?? []).includes(channelHint) &&
        (channelHint === 'qq' || channelHint === 'wechat')

      // R2：服务缺失 / getContext 不可用 → 无独立可信 PC 证明 → DENY
      if (providers.length === 0) {
        // 用户显式声明「该通道的标记即视为已绑定」时放行（仅限聊天通道）。
        if (markerTrusted && sessionId !== null && sessionId.length > 0 && channelHint !== null) {
          return allowChannel(channelHint === 'wechat' ? 'wechat' : 'qq', `按通道标记信任（${channelHint}）：该会话没有 live 来源，标记由用户显式声明`)
        }
        // PC-only 安装没有任何聊天插件，也就没有聊天会话可言：本机信任模式下放行。
        if (trustLocal && sessionId !== null && sessionId.length > 0) {
          return allowLocal('本机信任模式：无聊天身份服务，按本机会话处理')
        }
        return deny('聊天身份服务缺失，无独立可信 PC 证明，拒绝个人记忆访问')
      }

      if (!sessionId) {
        return deny('无法定位会话，缺少来源证明，拒绝个人记忆访问')
      }

      // 任一 provider 抛错都按失败处理：一个读不出来的来源可能正藏着聊天会话。
      let raw: ReturnType<QqbotContextGateLike['getContext']> = null
      let hasRawSource = false
      try {
        for (const provider of providers) {
          const answer = provider.getContext(sessionId)
          if (answer !== null && answer !== undefined) hasRawSource = true
          if (raw === null && answer !== null && answer !== undefined) raw = answer
        }
      } catch {
        return deny('来源查询失败，拒绝个人记忆访问')
      }

      // A source object exists but is malformed (no `platform`) is *not* the same
      // as having no source: it is a service that answered something we do not
      // understand. That must never be promoted to "local" by the trust switch.
      // （`hasRawSource` 已在上面按「任一 provider 返回过对象」统计。）
      const source: OwnerSourceView | null =
        raw !== null && raw !== undefined && typeof raw.platform === 'string'
          ? {
              platform: raw.platform,
              conversationType: raw.conversationType,
              isPrivate: raw.isPrivate,
              ownerId: raw.ownerId,
              identified: raw.identified,
            }
          : null

      // 任一通道登记过这个会话，都算「已知聊天会话」（缺 live 来源时必须拒绝）。
      let knownQqSession = false
      for (const provider of providers) {
        const known =
          typeof provider.isKnownSession === 'function'
            ? provider.isKnownSession(sessionId)
            : typeof provider.isKnownQqSession === 'function'
              ? provider.isKnownQqSession(sessionId)
              : false
        if (known === true) knownQqSession = true
      }
      // 任一通道的注册表读不出来，都不足以确认「这个会话不是聊天会话」。
      const registryHealthy = providers.every(
        (provider) => (typeof provider.isRegistryHealthy === 'function' ? provider.isRegistryHealthy() !== false : true),
      )

      // 标记信任只补「没有任何相反证据」这一格：没有 live 来源、也不是已知会话。
      if (markerTrusted && !hasRawSource && !knownQqSession && channelHint !== null) {
        return allowChannel(channelHint === 'wechat' ? 'wechat' : 'qq', `按通道标记信任（${channelHint}）：没有 live 来源与登记记录，标记由用户显式声明`)
      }

      const provenance = classifySessionProvenance({
        serviceAvailable: true,
        source,
        knownQqSession,
        registryHealthy,
      })

      // 本机信任模式只补「没有 live 来源」这一格。
      // 已知 QQ 会话（qq-missing）、注册表异常、以及平台不可识别的 live 来源
      // 都不在此列：那三种情况分别意味着异常、不可信、和「我们不认识的通道」。
      if (
        trustLocal
        && provenance.kind === 'unknown'
        && !hasRawSource
        && !knownQqSession
        && registryHealthy
      ) {
        return allowLocal('本机信任模式：会话无 live 来源且不属于任何已知 QQ 会话，按本机会话处理')
      }
      // WP-NEXT-01E: QQ personal memory disabled until WP-NEXT-01F canary.
      // trusted-pc (Desktop) path is unaffected.
      if (provenance.kind === 'qq' && !qqPersonalMemory) {
        return deny('QQ 个人记忆读写未启用（WP-NEXT-01E），拒绝访问')
      }
      return decideByProvenance(provenance)
    } catch {
      return deny('Owner 门禁异常，拒绝个人记忆访问')
    }
  }
}

/** OwnerGate 回调类型（与 tools.ts 对齐；始终返回 decision）。 */
export type OwnerGateForAgentFn = (agent: unknown, channelHint?: string | null) => OwnerAccessDecision

/** 从 agent 对象提取 sessionId（session.id 或 header.id）。 */
export function sessionIdOfAgent(agent: unknown): string | null {
  if (agent === null || typeof agent !== 'object') return null
  const session =
    (agent as { session?: unknown }).session !== undefined
      ? (agent as { session: unknown }).session
      : agent
  if (session === null || typeof session !== 'object') return null
  const direct = (session as { id?: unknown }).id
  if (typeof direct === 'string' && direct.length > 0) return direct
  const header = (session as { header?: unknown }).header
  if (header !== null && typeof header === 'object') {
    const hid = (header as { id?: unknown }).id
    if (typeof hid === 'string' && hid.length > 0) return hid
  }
  return null
}
