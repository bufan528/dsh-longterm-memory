/**
 * 外部聊天通道 ↔ 长期记忆联动的共享契约。
 *
 * 这一层只放「纯数据 + 纯函数」：配置形状、会话事实读取、来源判定、以及
 * 三个执行点（常驻记忆注入 / 每步检索 / 会话结束写回）的决策函数。客户端页面
 * 用同一套函数把「若现在执行会怎样」展示给用户，宿主端用它们做真正的后端拦截，
 * 所以页面上的开关与后端的执行结果不可能不一致。
 *
 * 通道范围：本文件最初只服务 QQ 接入，现在同时服务**微信机器人**接入。
 * 两个通道共用同一套判定，差别只在「用哪一组标记识别会话」和「各自一份策略」；
 * 文件与导出名保留 `qq-linkage` 是为了不破坏既有安装的导入路径，语义上它已经
 * 是「外部通道联动」。
 *
 * 重要事实（见 docs/qq-integration.md、docs/wechat-integration.md 与
 * docs/evidence/qq-official-plugin.md）：
 *
 * 1. 官方 QQ 插件（@tencent-connect/dsh-qqbot 0.5.2，cordis name `im-qqbot`）
 *    不注册任何 cordis 服务，因此不存在「问它 QQ 侧状态」的跨插件接口。
 * 2. 它创建 DSH 会话时只写 `meta: { cwd, agentPreset? }`，不写来源标记；
 *    但 DSH 的会话 header 支持 `origin` / `agentPreset` / `cwd` / `parentSession`
 *    四个可验证字段（@deepseek-ai/dsh-session 的 SessionStore.prepare）。
 * 3. 因此「哪些会话来自某个外部通道」只能在用户显式声明标记（origin / preset /
 *    cwd）之后才可判定；没有声明时一律是 `unidentified`，绝不猜测。
 * 4. 微信桥接没有官方 DSH 插件，桥接包名与状态路由由用户配置；本插件不假设
 *    任何具体实现存在，也不把「未配置」说成「已接入」。
 *
 * @module dsh-longterm-memory/shared/qq-linkage
 */

/** QQ 通道的联动保护模式（历史枚举名，保存在既有用户的设置里）。 */
export const QQ_LINKAGE_MODES = ['off', 'deny-qq', 'allowlist'] as const

export type QqLinkageMode = (typeof QQ_LINKAGE_MODES)[number]

/** 单通道的保护模式（通道中立；`deny` 表示拒绝该通道）。 */
export const CHANNEL_MODES = ['off', 'deny', 'allowlist'] as const

export type ChannelMode = (typeof CHANNEL_MODES)[number]

/** 外部通道产生的候选记忆如何处理。 */
export const QQ_WRITE_MODES = ['inbox-only', 'direct'] as const

export type QqWriteMode = (typeof QQ_WRITE_MODES)[number]

/** 可接入的外部聊天通道。 */
export const EXTERNAL_CHANNELS = ['qq', 'wechat'] as const

export type ExternalChannel = (typeof EXTERNAL_CHANNELS)[number]

export function isExternalChannel(value: unknown): value is ExternalChannel {
  return typeof value === 'string' && (EXTERNAL_CHANNELS as readonly string[]).includes(value)
}

/** 用于识别会话归属的标记集合。 */
export interface SessionMarkers {
  /** `session.header.origin` 的精确值。 */
  origins: string[]
  /** `session.header.agentPreset` 的精确值。 */
  presets: string[]
  /** `session.header.cwd` 的绝对路径；Windows 下大小写不敏感。 */
  cwds: string[]
}

/**
 * 微信桥接的接入事实。
 *
 * DSH 没有官方微信插件，因此桥接的包名 / entry id / 状态路由都必须由用户声明。
 * 三者都为空时页面会如实显示「未配置桥接」，而不是猜一个包名去探测。
 *
 * `statusRoute` 必须是同源绝对路径（以 `/` 开头）。探测是浏览器里的同源 fetch，
 * 允许外部 URL 会把「读状态」变成「向任意主机发请求」，因此这里在归一化时直接
 * 丢弃不合规的值。
 */
export interface WechatBridgeConfig {
  /**
   * 桥接识别方式：
   * - `'auto'`（默认）：从宿主插件清单里自动认出已安装的已知微信 bot 插件；
   * - 已知插件 id（见 {@link WECHAT_BRIDGE_PRESETS}）：指定用哪一套包名/路由/状态词表；
   * - `''`：手动模式，完全使用下面的三个字段。
   */
  preset: string
  /** 桥接插件的 npm 包名，用于插件清单核对。 */
  packageName: string
  /** 桥接插件的 cordis entry id，用于插件清单核对。 */
  entryId: string
  /** 只读状态路由，形如 `/wechatbot/status`；空表示未配置。 */
  statusRoute: string
}

/**
 * 一个已知微信 bot 插件的接入事实。
 *
 * 这些值是**从各插件实际注册的路由/entry 读出来的**，不是猜的：DSH 没有官方微信
 * 插件，社区实现各有各的状态词表（`bound` / `logged-in` / `online`…），所以每个
 * 预设自带一张词表，把它的取值折成本插件的五类结论。
 */
export interface WechatBridgePreset {
  id: string
  /** 面板上显示的名字。 */
  label: string
  packageName: string
  entryId: string
  /** 只读状态路由；空表示该插件不暴露状态路由，只能靠插件清单判断。 */
  statusRoute: string
  /** 状态 JSON 里 phase 所在的路径（点号分隔），默认 `phase`。 */
  phasePath?: string
  /** 该插件自己的状态值 → 本插件的结论。 */
  phaseAliases?: Readonly<Record<string, 'bound' | 'unbound' | 'failed'>>
  /** 已知的局限性（面板与文档都会展示）。 */
  note: string
}

/** 自动识别时按此顺序匹配；越靠前的实现越接近 qqbot 的形态。 */
export const WECHAT_BRIDGE_PRESETS: readonly WechatBridgePreset[] = [
  {
    id: 'dsh-wechat',
    label: 'dsh-wechat（iLink / ClawBot）',
    packageName: 'dsh-wechat',
    entryId: 'dsh-wechat',
    statusRoute: '/wechat/api/status',
    phaseAliases: { 'logged-in': 'bound', scaned: 'unbound', failed: 'failed' },
    note: '状态来自它自己的 GET /wechat/api/status；词表为 logged-in / scaned / failed。它把微信消息投进已有 DSH 会话，不注册身份服务。',
  },
  {
    id: 'dsh-channel-wechat-ilink',
    label: 'dsh-channel-wechat-ilink（微信通道）',
    packageName: 'dsh-channel-wechat-ilink',
    entryId: 'wechat-channel',
    statusRoute: '',
    note: '不注册状态路由，也不注册身份服务；本插件只能通过宿主插件清单判断它装没装、启没启用。会话来源需用标记声明。',
  },
  {
    id: 'mindlink-wechat-bot',
    label: '@mindlink-ai/dsh-wechat-bot',
    packageName: '@mindlink-ai/dsh-wechat-bot',
    entryId: 'wechat-bot',
    statusRoute: '/wechat-bot/state',
    phasePath: 'connection.state',
    phaseAliases: { online: 'bound', unpaired: 'unbound', error: 'failed' },
    note: '状态来自 GET /wechat-bot/state 的 connection.state；它另外提供 wechatBot 服务（status/send/sendFile），但同样没有按会话的来源身份。',
  },
  {
    id: 'dsh-channel-wechat',
    label: 'dsh-channel-wechat',
    packageName: 'dsh-channel-wechat',
    entryId: 'channel-wechat',
    statusRoute: '',
    note: '不注册状态路由；只能靠插件清单判断加载状态，会话来源需用标记声明。',
  },
]

/** 按 id 取预设；未知 id 返回 null。 */
export function wechatPreset(id: string): WechatBridgePreset | null {
  return WECHAT_BRIDGE_PRESETS.find((preset) => preset.id === id) ?? null
}

export const EMPTY_MARKERS: SessionMarkers = { origins: [], presets: [], cwds: [] }

export const DEFAULT_BRIDGE: WechatBridgeConfig = { preset: 'auto', packageName: '', entryId: '', statusRoute: '' }

/** 单个外部通道的完整策略。 */
export interface ChannelPolicy {
  mode: ChannelMode
  /** 判定为该通道会话的标记。 */
  markers: SessionMarkers
  /** 该通道会话写回候选记忆的方式。 */
  writeMode: QqWriteMode
  /** 是否允许该通道会话调用模型的记忆工具。 */
  allowTools: boolean
  /**
   * 是否把「命中该通道标记」直接当作 Owner 已绑定（默认 `false`）。
   *
   * 真实的微信 bot 插件都不注册按会话的身份服务（见 {@link WECHAT_BRIDGE_PRESETS}），
   * 因此默认情况下微信会话会被 Owner 门禁拒绝——这是 fail-closed 的正确结果。
   * 打开这个开关等于声明「这些标记只可能来自我自己配置的桥接」，代价是：任何能
   * 写出同样 `origin/agentPreset/cwd` 的会话都会被当成已绑定。
   */
  trustMarkersAsOwner: boolean
}

/** 微信通道策略 + 桥接事实。 */
export interface WechatChannelConfig extends ChannelPolicy {
  bridge: WechatBridgeConfig
}

/**
 * 一次局部更新允许提交的形状：所有字段可省略，`wechat.bridge` 也可以只改一项。
 *
 * 这样页面只改一个开关时不必回传整份配置，宿主端也不会把没提到的字段抹掉。
 */
export interface QqLinkagePatch extends Partial<Omit<QqLinkageConfig, 'wechat'>> {
  wechat?: Partial<Omit<WechatChannelConfig, 'bridge'>> & { bridge?: Partial<WechatBridgeConfig> }
}

/**
 * QQ 接入与长期记忆的联动配置（保存在 Vault 的既有设置里，不新建数据库）。
 *
 * 顶层字段是 QQ 通道的策略（历史形状，保持兼容）；`wechat` 是微信通道的策略。
 * 两个通道默认都是 `off`，即**不做任何配置时行为与未接入任何机器人时完全一致**。
 */
export interface QqLinkageConfig {
  /**
   * `off`：不拦截，保持与未接入 QQ 时完全相同的既有行为。
   * `deny-qq`：命中 QQ 标记的会话不读取记忆、不直接写回记忆（等价于通道 `deny`）。
   * `allowlist`：只有命中「受信标记」的会话才读取记忆，其余（含外部通道与未识别）一律不读。
   */
  mode: QqLinkageMode
  /** 判定为 QQ 会话的标记。 */
  qqMarkers: SessionMarkers
  /** `allowlist` 模式下判定为受信（本机桌面）会话的标记。 */
  trustedMarkers: SessionMarkers
  /** QQ 会话写回候选记忆的方式。 */
  writeMode: QqWriteMode
  /** 是否允许 QQ 会话调用模型的记忆工具。 */
  allowTools: boolean
  /** 微信机器人通道策略（含桥接事实）。 */
  wechat: WechatChannelConfig
}

export const DEFAULT_CHANNEL_POLICY: ChannelPolicy = {
  mode: 'off',
  markers: EMPTY_MARKERS,
  writeMode: 'inbox-only',
  allowTools: false,
  trustMarkersAsOwner: false,
}

export const DEFAULT_WECHAT_CHANNEL: WechatChannelConfig = {
  ...DEFAULT_CHANNEL_POLICY,
  bridge: DEFAULT_BRIDGE,
}

/**
 * 默认值刻意选择「保持现状」：两个通道都是 `off` 时，本插件的行为与未接入任何
 * 机器人时完全一致，不会因为一次升级而改变既有用户的记忆注入结果。
 */
export const DEFAULT_QQ_LINKAGE: QqLinkageConfig = {
  mode: 'off',
  qqMarkers: EMPTY_MARKERS,
  trustedMarkers: EMPTY_MARKERS,
  writeMode: 'inbox-only',
  allowTools: false,
  wechat: DEFAULT_WECHAT_CHANNEL,
}

/** 从 DSH 会话/Agent 上能可靠读到的字段。读不到的一律为 `null`。 */
export interface SessionFacts {
  sessionId: string | null
  cwd: string | null
  origin: string | null
  agentPreset: string | null
  parentSession: string | null
}

/** 会话归属判定结果。 */
export type ChannelKind = 'qq' | 'wechat' | 'trusted' | 'unidentified'

/** 判定所依据的标记种类。 */
export type MarkerKind = 'origin' | 'preset' | 'cwd'

export interface Provenance {
  channel: ChannelKind
  /** 命中的标记种类；未命中为 `null`。 */
  matchedBy: MarkerKind | null
  /** 命中的标记值；未命中为 `null`。 */
  marker: string | null
  /** 人类可读的判定理由，页面直接展示。 */
  reason: string
}

/** 三个执行点。 */
export type EnforcementPoint = 'standing' | 'recall' | 'write' | 'tools'

/** 一个执行点的决策结果。 */
export interface LinkageDecision {
  /** 该执行点是否允许继续（写回点表示「是否允许直接落盘」）。 */
  allowed: boolean
  channel: ChannelKind
  reason: string
}

const CHANNEL_LABEL: Record<ChannelKind, string> = {
  qq: 'QQ 会话',
  wechat: '微信会话',
  trusted: '受信会话',
  unidentified: '未识别来源的会话',
}

const MODE_LABEL: Record<QqLinkageMode, string> = {
  off: '联动保护未启用',
  'deny-qq': '已启用：拒绝 QQ 会话读取记忆',
  allowlist: '已启用：仅受信会话可读取记忆',
}

export function channelLabel(channel: ChannelKind): string {
  return CHANNEL_LABEL[channel]
}

export function modeLabel(mode: QqLinkageMode): string {
  return MODE_LABEL[mode]
}

/** 归一化 cwd：去尾部分隔符，Windows 下统一大小写。 */
export function normalizeCwd(value: string): string {
  const trimmed = value.trim().replace(/[\\/]+$/, '')
  return /^[a-zA-Z]:/.test(trimmed) ? trimmed.toLowerCase() : trimmed
}

function readField(value: unknown, key: string): unknown {
  if (value === null || typeof value !== 'object') return undefined
  return (value as Record<string, unknown>)[key]
}

function readString(value: unknown, key: string): string | null {
  const found = readField(value, key)
  return typeof found === 'string' && found.length > 0 ? found : null
}

function nonEmptyArray(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.filter((entry): entry is string => typeof entry === 'string' && entry.trim().length > 0)
}

/**
 * 从「Agent / Session / 会话 header」中的任意一个已知形状里读取会话事实。
 *
 * 宿主在三个执行点给出的对象形状不同（`context.agent`、`session/event` 的
 * session、工具执行上下文里的 `exec.agent`），这里统一兼容，读不到就返回
 * `null`，绝不用默认值假装读到了。
 */
export function readSessionFacts(candidate: unknown): SessionFacts {
  const direct = candidate !== null && typeof candidate === 'object' ? (candidate as Record<string, unknown>) : null
  const session =
    readField(direct, 'session') !== undefined ? readField(direct, 'session') : direct
  const header = readField(session, 'header')
  // 三种已知形状都要能读：`{ agent: { session: { header } } }`、
  // `{ session: { header } }`、以及 header 对象本身直接传。字段优先取
  // `session.header`，再回落到会话对象自身——DSH 的 `Session` 把 id/cwd 等放在
  // header 上，但调用方也可能只交出 header。
  const facts: SessionFacts = {
    sessionId:
      readString(session, 'id') ??
      readString(direct, 'id') ??
      readString(header, 'id'),
    cwd: readString(header, 'cwd') ?? readString(session, 'cwd'),
    origin: readString(header, 'origin') ?? readString(session, 'origin'),
    agentPreset: readString(header, 'agentPreset') ?? readString(session, 'agentPreset'),
    parentSession: readString(header, 'parentSession') ?? readString(session, 'parentSession'),
  }
  return facts
}

function matchMarkers(markers: SessionMarkers, facts: SessionFacts): { kind: MarkerKind; marker: string } | null {
  const origin = facts.origin
  for (const marker of nonEmptyArray(markers.origins)) {
    if (origin !== null && origin === marker) return { kind: 'origin', marker }
  }
  const preset = facts.agentPreset
  for (const marker of nonEmptyArray(markers.presets)) {
    if (preset !== null && preset === marker) return { kind: 'preset', marker }
  }
  const cwd = facts.cwd
  if (cwd !== null) {
    const normalized = normalizeCwd(cwd)
    for (const marker of nonEmptyArray(markers.cwds)) {
      if (normalized === normalizeCwd(marker)) return { kind: 'cwd', marker }
    }
  }
  return null
}

/** 标记是否完全为空（此时无法识别任何来源）。 */
export function markersEmpty(markers: SessionMarkers): boolean {
  return nonEmptyArray(markers.origins).length === 0 && nonEmptyArray(markers.presets).length === 0 && nonEmptyArray(markers.cwds).length === 0
}

function describeMatch(kind: MarkerKind, marker: string): string {
  const field = kind === 'origin' ? '会话 origin' : kind === 'preset' ? '会话 agentPreset' : '会话 cwd'
  return `${field} 命中标记「${marker}」`
}

/**
 * 判定会话归属。
 *
 * 顺序是 QQ → 微信 → 受信：外部通道标记优先于受信标记，同时命中时按外部通道
 * 处理（宁可收紧也不放宽）。两个外部通道之间按 QQ 优先，避免「一个会话同时
 * 命中两组标记」时出现两条互斥结论。
 */
export function classifyProvenance(facts: SessionFacts, config: QqLinkageConfig): Provenance {
  const qq = matchMarkers(config.qqMarkers, facts)
  if (qq !== null) {
    return { channel: 'qq', matchedBy: qq.kind, marker: qq.marker, reason: describeMatch(qq.kind, qq.marker) }
  }
  const wechat = matchMarkers(config.wechat.markers, facts)
  if (wechat !== null) {
    return { channel: 'wechat', matchedBy: wechat.kind, marker: wechat.marker, reason: describeMatch(wechat.kind, wechat.marker) }
  }
  const trusted = matchMarkers(config.trustedMarkers, facts)
  if (trusted !== null) {
    return { channel: 'trusted', matchedBy: trusted.kind, marker: trusted.marker, reason: describeMatch(trusted.kind, trusted.marker) }
  }
  return {
    channel: 'unidentified',
    matchedBy: null,
    marker: null,
    reason: '会话 header 中没有可与标记匹配的 origin/agentPreset/cwd',
  }
}

/**
 * 取某个外部通道当前生效的策略。
 *
 * QQ 的历史配置是平铺的五个字段，这里做一次映射，让判定函数只有一套实现；
 * 页面与宿主读的是同一份映射，因此不存在「页面按 A 判定、后端按 B 执行」。
 */
export function policyForChannel(config: QqLinkageConfig, channel: ExternalChannel): ChannelPolicy {
  if (channel === 'wechat') {
    return {
      mode: config.wechat.mode,
      markers: config.wechat.markers,
      writeMode: config.wechat.writeMode,
      allowTools: config.wechat.allowTools,
      trustMarkersAsOwner: config.wechat.trustMarkersAsOwner,
    }
  }
  return {
    mode: config.mode === 'deny-qq' ? 'deny' : config.mode,
    markers: config.qqMarkers,
    writeMode: config.writeMode,
    allowTools: config.allowTools,
    // QQ 的身份来自 qqbotContext，不需要这条兜底。
    trustMarkersAsOwner: false,
  }
}

/** 是否有任一外部通道处于「仅受信会话」模式。 */
export function allowlistActive(config: QqLinkageConfig): boolean {
  return policyForChannel(config, 'qq').mode === 'allowlist' || policyForChannel(config, 'wechat').mode === 'allowlist'
}

/**
 * 通道策略是否处于「会改变运行行为」的状态（任一通道非 off）。
 *
 * 供页面 / 诊断判断「策略到底有没有在跑」，而不是只看单个开关。
 */
export function channelEnforcing(config: QqLinkageConfig, channel: ExternalChannel): boolean {
  return policyForChannel(config, channel).mode !== 'off'
}

function decision(allowed: boolean, channel: ChannelKind, reason: string): LinkageDecision {
  return { allowed, channel, reason }
}

/**
 * 读取类执行点（常驻记忆注入、每步检索）的决策。
 *
 * - 受信会话：一律放行。
 * - 未识别会话：只有存在 `allowlist` 通道时拒绝（那是全局「仅受信」语义）。
 * - 外部通道：按**该通道自己的**模式判定；`deny` 拒绝，`allowlist` 拒绝，
 *   `off` 放行（既有行为不变）。
 */
export function decideRead(provenance: Provenance, config: QqLinkageConfig): LinkageDecision {
  const channel = provenance.channel
  if (channel === 'trusted') {
    return decision(true, channel, `${CHANNEL_LABEL.trusted}命中受信标记，允许读取记忆（${provenance.reason}）`)
  }
  if (channel === 'unidentified') {
    if (allowlistActive(config)) {
      return decision(false, channel, '未识别来源的会话在「仅受信会话」模式下默认拒绝读取记忆')
    }
    return decision(true, channel, '未识别来源的会话不命中任何外部通道策略，允许读取记忆')
  }
  const policy = policyForChannel(config, channel)
  if (policy.mode === 'allowlist') {
    return decision(false, channel, `${CHANNEL_LABEL[channel]}在「仅受信会话」模式下不允许读取记忆（${provenance.reason}）`)
  }
  if (policy.mode === 'deny') {
    return decision(
      false,
      channel,
      `${CHANNEL_LABEL[channel]}命中${CHANNEL_LABEL[channel]}标记，按「拒绝该通道读取」策略不注入记忆（${provenance.reason}）`,
    )
  }
  return decision(true, channel, `${MODE_LABEL.off}：不拦截任何会话`)
}

/** 写回类执行点（会话结束提取候选记忆）的决策：是否允许直接落盘。 */
export function decideWrite(provenance: Provenance, config: QqLinkageConfig): LinkageDecision {
  const channel = provenance.channel
  if (channel === 'trusted') {
    return decision(true, channel, `${CHANNEL_LABEL.trusted}不属于外部通道，写回方式沿用既有规则`)
  }
  if (channel === 'unidentified') {
    if (allowlistActive(config)) {
      return decision(false, channel, '未识别来源的会话在「仅受信会话」模式下一律只进收件箱，不直接落盘')
    }
    return decision(true, channel, '未识别来源的会话不命中任何外部通道策略，写回方式沿用既有规则')
  }
  const policy = policyForChannel(config, channel)
  if (policy.mode === 'off') {
    return decision(true, channel, `${MODE_LABEL.off}：写回方式沿用既有规则`)
  }
  if (policy.writeMode === 'inbox-only') {
    return decision(false, channel, `${CHANNEL_LABEL[channel]}的候选记忆只进入收件箱，等待人工确认`)
  }
  return decision(true, channel, `${CHANNEL_LABEL[channel]}的候选记忆允许按既有规则直接落盘`)
}

/** 模型工具执行点的决策。 */
export function decideTools(provenance: Provenance, config: QqLinkageConfig): LinkageDecision {
  const channel = provenance.channel
  if (channel === 'trusted') {
    return decision(true, channel, `${CHANNEL_LABEL.trusted}不属于外部通道，工具可用`)
  }
  if (channel === 'unidentified') {
    if (allowlistActive(config)) {
      return decision(false, channel, '未识别来源的会话不允许调用记忆工具')
    }
    return decision(true, channel, '未识别来源的会话不命中任何外部通道策略，工具可用')
  }
  const policy = policyForChannel(config, channel)
  if (policy.mode === 'off') {
    return decision(true, channel, `${MODE_LABEL.off}：工具不拦截`)
  }
  if (policy.allowTools) {
    return decision(true, channel, `已允许${CHANNEL_LABEL[channel]}调用记忆工具`)
  }
  return decision(false, channel, `${CHANNEL_LABEL[channel]}不允许调用记忆工具（${provenance.reason}）`)
}

/** 判断配置是否被真正执行（供页面如实显示，而不是只显示开关）。 */
export interface LinkageRuntimeStatus {
  mode: QqLinkageMode
  /** 是否有任一通道处于会改变运行行为的状态。 */
  enforcing: boolean
  /** QQ 标记是否已配置，未配置则 QQ 会话无法被识别。 */
  qqIdentifiable: boolean
  /** 微信通道是否处于会改变运行行为的状态。 */
  wechatEnforcing: boolean
  /** 微信标记是否已配置，未配置则微信会话无法被识别。 */
  wechatIdentifiable: boolean
  /**
   * 是否**已观测到**宿主在为常驻提示词分区求值时传入会话上下文。
   * 只有为 `true` 时，常驻记忆注入才真的能按会话拦截。
   */
  sessionAwareStanding: boolean
  notes: string[]
}

/**
 * 汇总「这套策略在运行时到底能做到什么」。
 *
 * `sessionAwareStanding` 由宿主端上报：只有当 `ctx.systemPrompt.section()` 的
 * `text` 被宿主以 `{ agent, scope }` 调用时，常驻记忆注入才可能按会话拦截；
 * 未观测到时页面必须如实说明该执行点尚未获得验证。
 */
export function describeLinkageRuntime(config: QqLinkageConfig, sessionAwareStanding: boolean): LinkageRuntimeStatus {
  const notes: string[] = []
  const qq = policyForChannel(config, 'qq')
  const wechat = config.wechat
  const enforcing = qq.mode !== 'off' || wechat.mode !== 'off'
  const qqIdentifiable = !markersEmpty(qq.markers)
  const wechatIdentifiable = !markersEmpty(wechat.markers)
  if (!enforcing) notes.push('联动保护未启用：本插件的行为与未接入任何聊天机器人时完全相同。')
  if (qq.mode !== 'off' && !qqIdentifiable) {
    notes.push('尚未配置 QQ 标记：没有任何会话会被识别为 QQ，因此「拒绝 QQ」策略暂时不会命中任何会话。')
  }
  if (wechat.mode !== 'off' && !wechatIdentifiable) {
    notes.push('尚未配置微信标记：没有任何会话会被识别为微信，因此微信通道的策略暂时不会命中任何会话。')
  }
  if (allowlistActive(config) && markersEmpty(config.trustedMarkers)) {
    notes.push('「仅受信会话」模式需要配置受信标记；未配置时所有会话都会被拒绝读取记忆。')
  }
  if (!sessionAwareStanding && enforcing) {
    notes.push(
      '尚未观测到宿主为常驻提示词分区传入会话上下文：在首次模型回合确认之前，常驻记忆注入无法按会话拦截（每步检索与工具拦截不受影响）。',
    )
  }
  // 未启用任何策略时沿用既有提示：默认的 inbox-only 仍然会生效。
  if (qq.writeMode === 'inbox-only' && (qq.mode !== 'off' || !enforcing)) {
    notes.push('QQ 会话产生的候选记忆只进收件箱，需要人工确认后才成为长期记忆。')
  }
  if (wechat.mode !== 'off' && wechat.writeMode === 'inbox-only') {
    notes.push('微信会话产生的候选记忆只进收件箱，需要人工确认后才成为长期记忆。')
  }
  return { mode: config.mode, enforcing, qqIdentifiable, wechatEnforcing: wechat.mode !== 'off', wechatIdentifiable, sessionAwareStanding, notes }
}

/** 归一化一份可能来自 HTTP / 旧配置 / 磁盘的联动配置。 */
export function normalizeQqLinkage(input: unknown): QqLinkageConfig {
  const record = input !== null && typeof input === 'object' ? (input as Record<string, unknown>) : {}
  const mode = record['mode']
  const writeMode = record['writeMode']
  return {
    mode: (QQ_LINKAGE_MODES as readonly string[]).includes(mode as string) ? (mode as QqLinkageMode) : DEFAULT_QQ_LINKAGE.mode,
    qqMarkers: normalizeMarkers(record['qqMarkers']),
    trustedMarkers: normalizeMarkers(record['trustedMarkers']),
    writeMode: (QQ_WRITE_MODES as readonly string[]).includes(writeMode as string) ? (writeMode as QqWriteMode) : DEFAULT_QQ_LINKAGE.writeMode,
    allowTools: record['allowTools'] === true,
    wechat: normalizeWechatChannel(record['wechat']),
  }
}

/** 归一化一份单通道策略（不含桥接）。 */
export function normalizeChannelPolicy(input: unknown): ChannelPolicy {
  const record = input !== null && typeof input === 'object' ? (input as Record<string, unknown>) : {}
  return {
    mode: normalizeChannelMode(record['mode']),
    markers: normalizeMarkers(record['markers']),
    writeMode: (QQ_WRITE_MODES as readonly string[]).includes(record['writeMode'] as string)
      ? (record['writeMode'] as QqWriteMode)
      : DEFAULT_CHANNEL_POLICY.writeMode,
    allowTools: record['allowTools'] === true,
    trustMarkersAsOwner: record['trustMarkersAsOwner'] === true,
  }
}

/** 归一化微信通道（策略 + 桥接事实）。 */
export function normalizeWechatChannel(input: unknown): WechatChannelConfig {
  const record = input !== null && typeof input === 'object' ? (input as Record<string, unknown>) : {}
  return {
    ...normalizeChannelPolicy(record),
    bridge: normalizeBridge(record['bridge']),
  }
}

/** 归一化桥接事实：只接受同源绝对路径，其余一律清空而不是猜测。 */
export function normalizeBridge(input: unknown): WechatBridgeConfig {
  const record = input !== null && typeof input === 'object' ? (input as Record<string, unknown>) : {}
  return {
    preset: normalizeBridgePreset(record['preset']),
    packageName: readTrimmed(record['packageName'], 214),
    entryId: readTrimmed(record['entryId'], 120),
    statusRoute: normalizeStatusRoute(record['statusRoute']),
  }
}

/** 预设 id 只接受已知值或 `auto`；其余一律回落到 `auto`（不猜用户想手动填什么）。 */
function normalizeBridgePreset(value: unknown): string {
  if (typeof value !== 'string') return DEFAULT_BRIDGE.preset
  const trimmed = value.trim()
  if (trimmed === '' || trimmed === 'auto') return trimmed
  return wechatPreset(trimmed) === null ? DEFAULT_BRIDGE.preset : trimmed
}

function readTrimmed(value: unknown, max: number): string {
  if (typeof value !== 'string') return ''
  const trimmed = value.trim()
  return trimmed.length === 0 || trimmed.length > max ? '' : trimmed
}

function normalizeStatusRoute(value: unknown): string {
  if (typeof value !== 'string') return ''
  const trimmed = value.trim()
  if (trimmed.length === 0 || trimmed.length > 260) return ''
  if (!trimmed.startsWith('/') || trimmed.startsWith('//')) return ''
  if (/[\s?#]/.test(trimmed)) return ''
  return trimmed
}

function normalizeChannelMode(value: unknown): ChannelMode {
  if ((CHANNEL_MODES as readonly string[]).includes(value as string)) return value as ChannelMode
  // 旧配置可能把 QQ 的 `deny-qq` 写进通道策略：语义上就是「拒绝该通道」。
  return value === 'deny-qq' ? 'deny' : 'off'
}

/** 归一化一组标记：去空、去重、限长。 */
export function normalizeMarkers(input: unknown): SessionMarkers {
  const record = input !== null && typeof input === 'object' ? (input as Record<string, unknown>) : {}
  return {
    origins: normalizeList(record['origins']),
    presets: normalizeList(record['presets']),
    cwds: normalizeList(record['cwds']),
  }
}

const MAX_MARKERS = 32
const MAX_MARKER_LENGTH = 260

function normalizeList(input: unknown): string[] {
  if (!Array.isArray(input)) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const entry of input) {
    if (typeof entry !== 'string') continue
    const value = entry.trim()
    if (value.length === 0 || value.length > MAX_MARKER_LENGTH) continue
    const key = value.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(value)
    if (out.length >= MAX_MARKERS) break
  }
  return out
}
