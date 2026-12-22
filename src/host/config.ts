/**
 * Plugin configuration.
 *
 * DSH reads a plugin's `Config` export only if that plugin imports
 * `@deepseek-ai/schemastery`. A third-party plugin's module scope is not
 * guaranteed to resolve that package, and a failure there would take the whole
 * plugin down — so the row's `config` is validated here with `zod` instead, and
 * an invalid value falls back to its default with a warning rather than
 * preventing activation.
 *
 * Every field is documented in `docs/compatibility.md`; users set them in the
 * profile's `cordis.patch.yml`, which survives plugin upgrades.
 *
 * @module dsh-longterm-memory/host/config
 */

import { z } from 'zod'
import { DEFAULT_SETTINGS, type PluginSettings } from '../shared/protocol.js'

/** 联动标记集合：只校验形状，具体清洗在运行时归一化时完成。 */
const markersSchema = z
  .object({
    origins: z.array(z.string()).optional(),
    presets: z.array(z.string()).optional(),
    cwds: z.array(z.string()).optional(),
  })
  .strict()

/**
 * 微信桥接事实。
 *
 * `statusRoute` 只接受同源绝对路径：页面用同源 fetch 探测它，允许 `https://…`
 * 会把「读状态」变成「向任意主机发请求」，因此在配置边界就拒绝。
 */
const bridgeSchema = z
  .object({
    // 'auto' | 已知插件 id | ''（手动）。未知 id 在归一化时回落到 auto。
    preset: z.string().max(80).optional(),
    packageName: z.string().max(214).optional(),
    entryId: z.string().max(120).optional(),
    // 形状在配置层只校验「是字符串」：非法路由由 normalizeBridge 丢弃（整块配置
    // 因此不会被一个手写笔误拖垮）。管理页保存时走 `validateQqLinkagePatch`，
    // 那条路径会明确拒绝非法路由并返回 invalid-request。
    statusRoute: z.string().max(260).optional(),
  })
  .strict()

/** 单通道策略（微信通道在 QQ 的五个平铺字段之外另有 `bridge`）。 */
const channelSchema = z
  .object({
    // `deny-qq` 是 QQ 的历史写法，这里也接受：归一化时按 `deny` 处理，
    // 避免手写配置因为一个别名而整块回落到默认值。
    mode: z.enum(['off', 'deny', 'allowlist', 'deny-qq']).optional(),
    writeMode: z.enum(['inbox-only', 'direct']).optional(),
    allowTools: z.boolean().optional(),
    trustMarkersAsOwner: z.boolean().optional(),
    markers: markersSchema.optional(),
  })
  .strict()

export const pluginConfigSchema = z
  .object({
    /** Absolute path of the memory vault. Omitted means "discover it". */
    vaultPath: z.string().min(1).optional(),
    /** Interface language for the management page. */
    language: z.enum(['zh', 'en']).optional(),
    enableTools: z.boolean().optional(),
    enablePromptSection: z.boolean().optional(),
    standingBudgetTokens: z.number().int().min(0).max(20000).optional(),
    standingMaxItems: z.number().int().min(0).max(200).optional(),
    // 表现层开关：只决定「怎么表达」，不参与任何权限判定。
    standingSemanticGroups: z.boolean().optional(),
    standingTimeHints: z.boolean().optional(),
    standingQualityGate: z.boolean().optional(),
    standingCurrentWindowDays: z.number().int().min(1).max(3650).optional(),
    recallStrategy: z.enum(['legacy', 'hybrid']).optional(),
    semanticSearch: z.boolean().optional(),
    embeddingEndpoint: z.string().max(500).optional(),
    embeddingModel: z.string().max(120).optional(),
    gitSyncRemote: z.string().max(100).optional(),
    recallBudgetTokens: z.number().int().min(0).max(20000).optional(),
    recallMaxItems: z.number().int().min(0).max(200).optional(),
    enablePerStepRecall: z.boolean().optional(),
    enableAutoExtraction: z.boolean().optional(),
    enableLlmExtraction: z.boolean().optional(),
    redactSecrets: z.boolean().optional(),
    sensitiveNeedsConfirmation: z.boolean().optional(),
    maxCandidatesPerTurn: z.number().int().min(0).max(50).optional(),
    /**
     * QQ / 微信接入与长期记忆联动。
     *
     * 允许在 `cordis.patch.yml` 里预设策略（例如给独立 QQ profile 固定成
     * 「拒绝 QQ 读取」），管理页面上保存的选择会覆盖这里同名字段。
     * `wechat` 是微信机器人通道的策略与桥接事实；省略时微信通道为 `off`。
     */
    qqLinkage: z
      .object({
        mode: z.enum(['off', 'deny-qq', 'allowlist']).optional(),
        writeMode: z.enum(['inbox-only', 'direct']).optional(),
        allowTools: z.boolean().optional(),
        qqMarkers: markersSchema.optional(),
        trustedMarkers: markersSchema.optional(),
        wechat: channelSchema
          .extend({ bridge: bridgeSchema.optional() })
          .optional(),
      })
      .strict()
      .optional(),
  })
  .strict()

export type PluginConfig = z.infer<typeof pluginConfigSchema>

/**
 * Validate a raw Cordis row config into plugin settings.
 *
 * Unknown keys are reported, not fatal: the profile patch is user-edited, and a
 * typo should produce a warning in the management page rather than silence the
 * plugin.
 */
export function resolveConfig(raw: unknown): { settings: Partial<PluginSettings>; warnings: string[] } {
  const warnings: string[] = []
  if (raw === undefined || raw === null) return { settings: {}, warnings }
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    return { settings: {}, warnings: ['插件配置不是一个对象，已忽略并使用默认设置。'] }
  }
  const parsed = pluginConfigSchema.safeParse(raw)
  if (!parsed.success) {
    const unknownKeys = Object.keys(raw as Record<string, unknown>).filter(
      (key) => !(key in pluginConfigSchema.shape),
    )
    for (const key of unknownKeys) warnings.push(`未知的配置项 "${key}"，已忽略。`)
    // Retry with the known keys only, so one typo cannot discard the rest.
    const known: Record<string, unknown> = {}
    for (const key of Object.keys(pluginConfigSchema.shape)) {
      if (key in (raw as Record<string, unknown>)) known[key] = (raw as Record<string, unknown>)[key]
    }
    const retry = pluginConfigSchema.safeParse(known)
    if (retry.success) return { settings: retry.data as Partial<PluginSettings>, warnings }
    // A nested block can still be invalid (a typo inside `qqLinkage.wechat`, for
    // example). Dropping the whole profile config because of one nested typo
    // would take `vaultPath` down with it, so give up only that block.
    if (known['qqLinkage'] !== undefined) {
      const withoutLinkage: Record<string, unknown> = { ...known }
      delete withoutLinkage['qqLinkage']
      const fallback = pluginConfigSchema.safeParse(withoutLinkage)
      if (fallback.success) {
        warnings.push('qqLinkage 配置无效，已忽略这一块；其余配置照常生效。')
        return { settings: fallback.data as Partial<PluginSettings>, warnings }
      }
    }
    for (const issue of parsed.error.issues) {
      warnings.push(`配置项 ${issue.path.join('.') || '<root>'} 无效：${issue.message}`)
    }
    return { settings: {}, warnings }
  }
  return { settings: parsed.data as Partial<PluginSettings>, warnings }
}

/** Defaults the tests and the docs both refer to. */
export const CONFIG_DEFAULTS = DEFAULT_SETTINGS
