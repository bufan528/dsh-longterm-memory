/**
 * 微信机器人接入 ↔ 长期记忆联动：服务层集成测试（真实临时仓库，不 mock 文件系统）。
 *
 * 这个文件是「微信通道端到端」的自动化验收：它从 RPC 入口写配置，用同一份运行
 * 时判定一个微信会话，再让候选记忆真的走完「收件箱 → 人工确认 → 成为长期记忆」
 * 的链路，最后核对索引里的可见范围。任何一环只做了一半都会在这里暴露：
 *
 * 1. 配置：`wechat` 策略可经 `setQqLinkage` 持久化，非法桥接路由被拒绝；
 * 2. 判定：微信会话按自己的策略被拦截，QQ 通道的行为不受影响；
 * 3. 写回：微信来源的候选只进收件箱，确认后是 `wechat-private` 而不是 `shared`；
 * 4. 隔离：`wechat-private` 对桌面通道不可见，`qq-private` 对微信通道不可见；
 * 5. RPC：页面拿到的报告里带着微信配置，走的是真实 `dispatch`。
 *
 * @module tests/integration/wechat-linkage-service.test
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

import { cleanup, makeTempRoot } from '../helpers.js'
import { MemoryService } from '../../src/host/core/service.js'
import { dispatch } from '../../src/host/dsh/routes.js'
import {
  DEFAULT_BRIDGE,
  DEFAULT_QQ_LINKAGE,
  DEFAULT_WECHAT_CHANNEL,
  type QqLinkageConfig,
  type SessionMarkers,
} from '../../src/shared/qq-linkage.js'
import { ERROR_CODES, type QqLinkageReport } from '../../src/shared/protocol.js'

let root: string
let vault: string
let service: MemoryService
let configPath: string

const ASSERTED_MESSAGE = '请记住：我更喜欢用 PowerShell 而不是 bash。'

function markers(overrides: Partial<SessionMarkers> = {}): SessionMarkers {
  return { origins: [], presets: [], cwds: [], ...overrides }
}

/** 一个形状稳定的微信会话：用 agentPreset 标记，和真实桥接写法一致。 */
function wechatSession(id = 'wx-session'): { session: { id: string; header: { agentPreset: string } } } {
  return { session: { id, header: { agentPreset: 'wechat-bot' } } }
}

function desktopSession(id = 'desk-session'): { session: { id: string; header: { agentPreset: string } } } {
  return { session: { id, header: { agentPreset: 'default' } } }
}

beforeEach(async () => {
  root = await makeTempRoot('wechat-linkage-service')
  vault = join(root, 'DSH Memory')
  service = new MemoryService({ configuredVaultPath: vault })
  await service.initialize(vault)
  configPath = join(vault, '.dsh-memory', 'config.json')
})

afterEach(async () => {
  await cleanup(root)
})

async function readConfigFile(): Promise<{ settings?: Record<string, unknown> }> {
  return JSON.parse(await readFile(configPath, 'utf8')) as { settings?: Record<string, unknown> }
}

/** 打开微信通道的「拒绝读取 + 只进收件箱」，并声明会话标记。 */
async function enableWechat(): Promise<QqLinkageReport> {
  return service.setQqLinkage({
    wechat: {
      mode: 'deny',
      writeMode: 'inbox-only',
      allowTools: false,
      markers: markers({ presets: ['wechat-bot'] }),
    },
  })
}

describe('默认配置：微信通道默认关闭', () => {
  it('默认配置里微信通道是 off、桥接为空，且与 DEFAULT_QQ_LINKAGE 一致', () => {
    const settings = service.getSettings()
    expect(settings.qqLinkage).toEqual(DEFAULT_QQ_LINKAGE)
    expect(settings.qqLinkage.wechat).toEqual(DEFAULT_WECHAT_CHANNEL)
    expect(settings.qqLinkage.wechat.mode).toBe('off')
    expect(settings.qqLinkage.wechat.bridge).toEqual(DEFAULT_BRIDGE)
  })

  it('off 时微信形状的会话照常读取，不产生任何拦截计数', () => {
    const verdict = service.linkage.read(wechatSession())
    expect(verdict.decision.allowed).toBe(true)
    expect(verdict.provenance.channel).toBe('unidentified')
    expect(service.qqLinkageReport().counters).toEqual({
      standingBlocked: 0,
      recallBlocked: 0,
      writesForcedInbox: 0,
      toolsBlocked: 0,
    })
  })
})

describe('配置：持久化 / 深合并 / 边界校验', () => {
  it('设置微信策略后写入 config.json，重建服务后一致', async () => {
    const saved = await enableWechat()
    expect(saved.config.wechat.mode).toBe('deny')

    const onDisk = await readConfigFile()
    const stored = onDisk.settings?.['qqLinkage'] as QqLinkageConfig
    expect(stored.wechat.mode).toBe('deny')
    expect(stored.wechat.markers.presets).toEqual(['wechat-bot'])
    expect(stored.wechat.bridge).toEqual(DEFAULT_BRIDGE)

    const rebuilt = new MemoryService({ configuredVaultPath: vault })
    await rebuilt.initialize(vault)
    expect(rebuilt.getSettings().qqLinkage).toEqual(saved.config)
  })

  it('只改桥接的一个字段时，微信策略与桥接的其它字段都保留', async () => {
    await service.setQqLinkage({
      wechat: {
        mode: 'deny',
        markers: markers({ presets: ['wechat-bot'] }),
        bridge: { packageName: 'dsh-wechatbot', entryId: 'im-wechatbot', statusRoute: '/wechatbot/status' },
      },
    })
    const after = await service.setQqLinkage({ wechat: { bridge: { statusRoute: '/wx/status' } } })
    expect(after.config.wechat.mode).toBe('deny')
    expect(after.config.wechat.markers.presets).toEqual(['wechat-bot'])
    expect(after.config.wechat.bridge).toEqual({
      preset: 'auto',
      packageName: 'dsh-wechatbot',
      entryId: 'im-wechatbot',
      statusRoute: '/wx/status',
    })
  })

  it('非法微信配置被拒绝，且内存与磁盘配置都不变', async () => {
    const before = service.getSettings().qqLinkage
    const beforeFile = await readFile(configPath, 'utf8')
    for (const patch of [
      { wechat: { mode: 'deny-all' } },
      { wechat: { writeMode: 'sometimes' } },
      { wechat: { allowTools: 'yes' } },
      { wechat: { markers: { presets: 'wechat-bot' } } },
      { wechat: { bridge: { statusRoute: 'https://evil.example/status' } } },
      { wechat: { bridge: { statusRoute: '//evil.example/status' } } },
      { wechat: { bridge: { packageName: 42 } } },
    ]) {
      await expect(service.setQqLinkage(patch as never)).rejects.toMatchObject({ code: ERROR_CODES.invalid })
      expect(service.getSettings().qqLinkage).toEqual(before)
      expect(await readFile(configPath, 'utf8')).toBe(beforeFile)
    }
  })
})

describe('判定：微信会话按自己的策略拦截', () => {
  it('四个执行点分别计数，QQ 会话不受微信策略影响', async () => {
    await enableWechat()

    expect(service.linkage.read(wechatSession('wx-recall')).decision.allowed).toBe(false)
    expect(service.linkage.standing(wechatSession('wx-standing')).decision.allowed).toBe(false)
    expect(service.linkage.write(wechatSession('wx-write')).decision.allowed).toBe(false)
    expect(service.linkage.tools(wechatSession('wx-tools')).decision.allowed).toBe(false)

    const counters = service.qqLinkageReport().counters
    expect(counters.recallBlocked).toBe(1)
    expect(counters.standingBlocked).toBe(1)
    expect(counters.writesForcedInbox).toBe(1)
    expect(counters.toolsBlocked).toBe(1)

    // QQ 通道仍是 off（默认），QQ 形状的会话不该被微信策略误伤。
    expect(service.linkage.read(desktopSession()).decision.allowed).toBe(true)
    const samples = service.qqLinkageReport().sessions
    expect(samples.filter((sample) => sample.channel === 'wechat')).toHaveLength(4)
  })

  it('allowTools=true 时微信会话可以调用记忆工具，但仍只进收件箱', async () => {
    await service.setQqLinkage({
      wechat: { mode: 'deny', allowTools: true, markers: markers({ presets: ['wechat-bot'] }) },
    })
    expect(service.linkage.tools(wechatSession()).decision.allowed).toBe(true)
    expect(service.linkage.write(wechatSession()).decision.allowed).toBe(false)
  })

  it('报告里同时带出两个通道的运行时状态', async () => {
    await enableWechat()
    const runtime = service.qqLinkageReport().runtime
    expect(runtime.enforcing).toBe(true)
    expect(runtime.wechatEnforcing).toBe(true)
    expect(runtime.wechatIdentifiable).toBe(true)
    expect(runtime.qqIdentifiable).toBe(false)
  })
})

describe('写回：微信候选只进收件箱，确认后是 wechat-private', () => {
  it('微信来源的 turn 强制进收件箱，不产生 active 记忆', async () => {
    const result = await service.processTurn({
      userText: ASSERTED_MESSAGE,
      assistantText: '好的，我记下了。',
      sessionId: 'wx-turn',
      turn: 1,
      sourceChannel: 'wechat',
      forceInbox: true,
    })
    expect(result.applied).toEqual([])
    expect(result.pending.length).toBeGreaterThan(0)
    expect(service.search({ limit: 50 }).total).toBe(0)

    const candidate = service.listCandidates()[0]
    expect(candidate?.visibility).toBe('wechat-private')
    expect(candidate?.sourceChannels).toContain('wechat')
  })

  it('确认候选后记忆落在 wechat-private：桌面范围读不到，微信范围读得到', async () => {
    const result = await service.processTurn({
      userText: ASSERTED_MESSAGE,
      assistantText: '好的，我记下了。',
      sessionId: 'wx-turn',
      turn: 1,
      sourceChannel: 'wechat',
      forceInbox: true,
    })
    const pendingId = result.pending[0]?.id ?? ''
    expect(pendingId.length).toBeGreaterThan(0)
    await service.confirm(pendingId)

    const wechatView = service.search({
      limit: 50,
      includeNonCurrent: true,
      filters: { visibilities: ['shared', 'wechat-private'] },
    })
    expect(wechatView.total).toBe(1)
    expect(wechatView.hits[0]?.record.sourceChannels).toContain('wechat')

    const desktopView = service.search({
      limit: 50,
      includeNonCurrent: true,
      filters: { visibilities: ['shared', 'desktop-private'] },
    })
    expect(desktopView.total).toBe(0)

    const review = service.visibilityReview()
    expect(review.byVisibility['wechat-private']).toBe(1)
  })

  it('微信与 QQ 的私有记忆互不可见', async () => {
    const wx = await service.processTurn({
      userText: ASSERTED_MESSAGE,
      assistantText: '好的。',
      sessionId: 'wx-private',
      turn: 1,
      sourceChannel: 'wechat',
      forceInbox: true,
    })
    const qq = await service.processTurn({
      userText: '请记住：我的常用编辑器是 Vim。',
      assistantText: '好的。',
      sessionId: 'qq-private',
      turn: 2,
      sourceChannel: 'qq',
      forceInbox: true,
    })
    await service.confirm(wx.pending[0]?.id ?? '')
    await service.confirm(qq.pending[0]?.id ?? '')

    const wechatOnly = service.search({ limit: 50, includeNonCurrent: true, filters: { visibilities: ['shared', 'wechat-private'] } })
    const qqOnly = service.search({ limit: 50, includeNonCurrent: true, filters: { visibilities: ['shared', 'qq-private'] } })
    expect(wechatOnly.total).toBe(1)
    expect(qqOnly.total).toBe(1)
    expect(wechatOnly.hits[0]?.record.id).not.toBe(qqOnly.hits[0]?.record.id)
  })
})

describe('RPC：页面与后端读同一份配置', () => {
  it('dispatch qqLinkage 返回的报告包含微信配置与桥接事实', async () => {
    await service.setQqLinkage({
      wechat: { mode: 'deny', bridge: { packageName: 'dsh-wechatbot', statusRoute: '/wechatbot/status' } },
    })
    const report = (await dispatch(service, 'qqLinkage', {})) as QqLinkageReport
    expect(report.config.wechat.mode).toBe('deny')
    expect(report.config.wechat.bridge.statusRoute).toBe('/wechatbot/status')
    expect(report.runtime.wechatEnforcing).toBe(true)
  })

  it('dispatch setQqLinkage 写入微信策略并持久化', async () => {
    const result = (await dispatch(service, 'setQqLinkage', {
      config: { wechat: { mode: 'allowlist', markers: { presets: ['wechat-bot'] } } },
    })) as QqLinkageReport
    expect(result.config.wechat.mode).toBe('allowlist')
    expect(service.getSettings().qqLinkage.wechat.mode).toBe('allowlist')
    const onDisk = await readConfigFile()
    expect((onDisk.settings?.['qqLinkage'] as QqLinkageConfig).wechat.mode).toBe('allowlist')
  })

  it('dispatch 的非法桥接路由返回 invalid-request，且配置未变', async () => {
    await expect(
      dispatch(service, 'setQqLinkage', { config: { wechat: { bridge: { statusRoute: 'https://evil.example' } } } }),
    ).rejects.toMatchObject({ code: ERROR_CODES.invalid })
    expect(service.getSettings().qqLinkage.wechat.mode).toBe('off')
  })
})
