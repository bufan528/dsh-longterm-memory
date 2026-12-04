/**
 * 微信机器人通道：宿主执行点的端到端链路（假 Cordis ctx + 真实服务 + 真实仓库）。
 *
 * 与 `wechat-linkage-service.test.ts` 的分工：
 * - 那个文件走 RPC / 服务层，证明「配置 → 判定 → 写回 → 可见范围」；
 * - 这个文件走**宿主注册的真实执行点**（提示词分区回调、`session/event` 写回链、
 *   `installTools` 注册出来的工具），证明微信通道在宿主里真的被拦、真的被写，
 *   而不只是纯函数说会被拦。
 *
 * 覆盖：
 * 1. 常驻注入：微信会话被拒绝时返回空串，计数 +1；桌面证据的会话不受影响；
 * 2. 会话结束写回：微信会话的候选只进收件箱，且可见范围是 `wechat-private`；
 * 3. 模型工具：微信会话可以（allowTools=true）保存记忆，落盘为 `wechat-private`；
 *    未绑定的微信会话即使 allowTools=true 也被拒绝。
 *
 * @module tests/integration/wechat-channel-e2e.test
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { join } from 'node:path'

import { cleanup, makeTempRoot } from '../helpers.js'
import { MemoryService } from '../../src/host/core/service.js'
import {
  STANDING_SECTION_NAME,
  installStandingSection,
  installTurnExtraction,
  type CordisLike,
} from '../../src/host/dsh/inject.js'
import { installTools, type ToolDefinition } from '../../src/host/dsh/tools.js'
import type { SessionMarkers } from '../../src/shared/qq-linkage.js'

let root: string
let vault: string
let service: MemoryService

const ASSERTED_MESSAGE = '请记住：我更喜欢用 PowerShell 而不是 bash。'

function markers(overrides: Partial<SessionMarkers> = {}): SessionMarkers {
  return { origins: [], presets: [], cwds: [], ...overrides }
}

beforeEach(async () => {
  root = await makeTempRoot('wechat-channel-e2e')
  vault = join(root, 'DSH Memory')
  service = new MemoryService({ configuredVaultPath: vault })
  await service.initialize(vault)
})

afterEach(async () => {
  await cleanup(root)
})

/* ------------------------------------------------------------- 假 Cordis ctx */

interface FakeCtx extends CordisLike {
  services: Record<string, unknown>
  listeners: { name: string; listener: (...args: never[]) => unknown }[]
}

function fakeCtx(services: Record<string, unknown> = {}): FakeCtx {
  const ctx: FakeCtx = {
    services,
    listeners: [],
    get(name) {
      return this.services[name]
    },
    on(name, listener) {
      this.listeners.push({ name, listener })
      return () => undefined
    },
    effect(execute) {
      const result = execute()
      return typeof result === 'function' ? (result as () => void) : () => undefined
    },
    logger: { info: () => undefined, warn: () => undefined },
  }
  return ctx
}

/**
 * 微信桥接身份服务的替身。
 *
 * `wx*` 会话是已绑定的微信私聊；`wxgroup*` 是微信群聊；`desk*` 声明受信桌面平台
 * （仅用于对照「不是微信策略误伤」）。
 */
function mockWechatContext(opts: { ownerId?: string | null } = {}) {
  const ownerId = opts.ownerId === undefined ? 'owner-wx' : opts.ownerId
  return {
    getContext(sessionId: string) {
      if (sessionId.startsWith('wxgroup')) {
        return { platform: 'wechat', conversationType: 'group', isPrivate: false, ownerId, identified: true }
      }
      if (sessionId.startsWith('wx')) {
        return { platform: 'wechat', conversationType: 'c2c', isPrivate: true, ownerId, identified: true }
      }
      if (sessionId.startsWith('desk')) {
        return { platform: 'desktop', conversationType: 'c2c', isPrivate: true, ownerId: null, identified: true }
      }
      return null
    },
    isKnownSession(sessionId: string) {
      return sessionId.startsWith('wx')
    },
    isRegistryHealthy() {
      return true
    },
  }
}

interface AgentLike {
  session: { id: string; header: Record<string, string> }
}

function agentFor(sessionId: string, header: Record<string, string> = {}): AgentLike {
  return { session: { id: sessionId, header } }
}

/** 注册常驻分区并取回它的 `text` 回调（与宿主调用形状一致）。 */
function captureStandingText(wechatContext: unknown): (context?: unknown) => string {
  const sections: Record<string, unknown>[] = []
  const ctx = fakeCtx({
    ...(wechatContext === null ? {} : { wechatbotContext: wechatContext }),
    systemPrompt: {
      section: (section: Record<string, unknown>) => {
        sections.push(section)
        return () => undefined
      },
    },
  })
  expect(installStandingSection(ctx, service, {}, service.linkage)).toBe(true)
  expect(sections).toHaveLength(1)
  expect(sections[0]?.['name']).toBe(STANDING_SECTION_NAME)
  return sections[0]?.['text'] as (context?: unknown) => string
}

async function waitFor(predicate: () => boolean, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (predicate()) return
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 25))
  }
  throw new Error('waitFor: 条件在超时前未满足')
}

async function saveSharedMemory(): Promise<void> {
  await service.save({
    type: 'profile',
    title: '用户背景',
    summary: '后端工程师。',
    tags: [],
    confidence: 'high',
    importance: 90,
    visibility: 'shared',
  })
}

/** 打开微信通道：拒绝读取 + 只进收件箱 + 标记 `wechat-bot`。 */
async function enableWechat(): Promise<void> {
  await service.setQqLinkage({
    wechat: {
      mode: 'deny',
      writeMode: 'inbox-only',
      allowTools: false,
      markers: markers({ presets: ['wechat-bot'] }),
    },
  })
}

/* ------------------------------------------------------- 执行点 1：常驻注入 */

describe('常驻注入：微信会话被拦，桌面会话不受影响', () => {
  it('微信会话命中标记 → 分区文本为空，计数 +1', async () => {
    await saveSharedMemory()
    await enableWechat()
    const text = captureStandingText(mockWechatContext())

    const wechatBlock = text({ agent: agentFor('wx-standing', { agentPreset: 'wechat-bot' }) })
    expect(wechatBlock).toBe('')
    expect(service.qqLinkageReport().counters.standingBlocked).toBe(1)

    const samples = service.qqLinkageReport().sessions
    expect(samples[0]?.channel).toBe('wechat')
    expect(samples[0]?.reason).toContain('常驻注入')
  })

  it('不受信但也不是微信的会话 → 仍按既有策略注入（不是把所有人都拦住）', async () => {
    await saveSharedMemory()
    await enableWechat()
    const text = captureStandingText(mockWechatContext())

    const desktopBlock = text({ agent: agentFor('desk-standing', { agentPreset: 'default' }) })
    expect(desktopBlock).toContain('长期背景')
    expect(service.qqLinkageReport().counters.standingBlocked).toBe(0)
  })

  it('没有 wechatbotContext 时 fail-closed：分区文本为空', async () => {
    await saveSharedMemory()
    await enableWechat()
    const text = captureStandingText(null)
    expect(text({ agent: agentFor('wx-no-service', { agentPreset: 'wechat-bot' }) })).toBe('')
  })
})

/* ------------------------------------------------------- 执行点 2：结束写回 */

describe('结束写回：微信会话的候选只进收件箱', () => {
  it('turn/end 之后没有 active 记忆，候选可见范围是 wechat-private', async () => {
    await enableWechat()
    const ctx = fakeCtx({ wechatbotContext: mockWechatContext() })
    const notes: Record<string, string> = {}
    expect(installTurnExtraction(ctx, service, {
      ...service.getSettings(),
      enableAutoExtraction: true,
    }, notes, service.linkage)).toBe(true)

    const listener = ctx.listeners.find((entry) => entry.name === 'session/event')?.listener
    expect(listener).toBeDefined()
    if (listener === undefined) return
    // `session/event` 传的是 Session 本身（id + header），不是 agent 包装。
    const session = { id: 'wx-turn', header: { agentPreset: 'wechat-bot' } }
    const emit = (type: string, data: Record<string, unknown> = {}): void => {
      ;(listener as unknown as (s: unknown, e: unknown) => void)(session, { type, data, seq: 1, time: 1 })
    }
    emit('turn/start', { turn: 1 })
    emit('user/message', { text: ASSERTED_MESSAGE })
    emit('assistant/message', { text: '好的，我记下了。' })
    emit('turn/end', { turn: 1 })

    await waitFor(() => service.listCandidates().length > 0)
    expect(service.search({ limit: 50 }).total).toBe(0)

    const candidate = service.listCandidates()[0]
    expect(candidate?.visibility).toBe('wechat-private')
    expect(candidate?.sourceChannels).toContain('wechat')

    // 确认后仍是 wechat-private：微信写的东西不会被桌面默认读到。
    await service.confirm(candidate?.id ?? '')
    const desktopScope = service.search({
      limit: 50,
      includeNonCurrent: true,
      filters: { visibilities: ['shared', 'desktop-private'] },
    })
    const wechatScope = service.search({
      limit: 50,
      includeNonCurrent: true,
      filters: { visibilities: ['shared', 'wechat-private'] },
    })
    expect(desktopScope.total).toBe(0)
    expect(wechatScope.total).toBe(1)
  })
})

/* ------------------------------------------------------- 执行点 3：模型工具 */

describe('模型工具：微信会话按 allowTools 放行，落盘为 wechat-private', () => {
  function toolsWith(wechatContext: unknown): ToolDefinition[] {
    const registered: ToolDefinition[] = []
    const ctx = fakeCtx({
      ...(wechatContext === null ? {} : { wechatbotContext: wechatContext }),
      tools: {
        register: (definition: ToolDefinition) => {
          registered.push(definition)
          return () => undefined
        },
      },
    })
    installTools(ctx, service, service.linkage)
    return registered
  }

  it('allowTools=false → 微信会话调用 memory_search 被拒绝', async () => {
    await saveSharedMemory()
    await enableWechat()
    const search = toolsWith(mockWechatContext()).find((entry) => entry.name === 'memory_search')
    if (search === undefined) throw new Error('memory_search 未注册')
    await expect(
      search.execute({ query: '用户背景' }, { agent: agentFor('wx-tool-blocked', { agentPreset: 'wechat-bot' }) }),
    ).rejects.toThrow(/refused/)
  })

  it('allowTools=true → 微信会话保存的记忆是 wechat-private，且桌面检索不到', async () => {
    await enableWechat()
    await service.setQqLinkage({ wechat: { allowTools: true } })
    const save = toolsWith(mockWechatContext()).find((entry) => entry.name === 'memory_save')
    if (save === undefined) throw new Error('memory_save 未注册')

    const result = (await save.execute(
      { title: '微信侧偏好', content: '我更喜欢用命令行而不是图形界面。', type: 'preference' },
      { agent: agentFor('wx-tool-save', { agentPreset: 'wechat-bot' }) },
    )) as { id: string; status: string }
    expect(result.id.length).toBeGreaterThan(0)
    // 低置信度工具写入仍可能进收件箱；确认后核对可见范围。
    await service.confirm(result.id).catch(() => undefined)

    const wechatScope = service.search({
      limit: 50,
      includeNonCurrent: true,
      filters: { visibilities: ['shared', 'wechat-private'] },
    })
    const desktopScope = service.search({
      limit: 50,
      includeNonCurrent: true,
      filters: { visibilities: ['shared', 'desktop-private'] },
    })
    const hit = wechatScope.hits.find((entry) => entry.record.id === result.id)
    expect(hit).toBeDefined()
    expect(hit?.record.visibility).toBe('wechat-private')
    expect(desktopScope.hits.some((entry) => entry.record.id === result.id)).toBe(false)
  })

  it('微信未绑定 Owner → 即使 allowTools=true 也被拒绝', async () => {
    await enableWechat()
    await service.setQqLinkage({ wechat: { allowTools: true } })
    const save = toolsWith(mockWechatContext({ ownerId: null })).find((entry) => entry.name === 'memory_save')
    if (save === undefined) throw new Error('memory_save 未注册')
    await expect(
      save.execute(
        { title: '未绑定', content: '不该写入。', type: 'knowledge' },
        { agent: agentFor('wx-unbound', { agentPreset: 'wechat-bot' }) },
      ),
    ).rejects.toThrow(/refused/)
  })

  it('微信群聊 → 拒绝（矩阵不变）', async () => {
    await enableWechat()
    await service.setQqLinkage({ wechat: { allowTools: true } })
    const search = toolsWith(mockWechatContext()).find((entry) => entry.name === 'memory_search')
    if (search === undefined) throw new Error('memory_search 未注册')
    await expect(
      search.execute({ query: '用户背景' }, { agent: agentFor('wxgroup-tool', { agentPreset: 'wechat-bot' }) }),
    ).rejects.toThrow(/refused/)
  })
})

/* ------------------------------- 没有身份服务的真实微信 bot（标记信任放行） */

describe('真实微信 bot 没有身份服务时：标记信任打开后才读得到记忆', () => {
  /** 打开微信通道 + 标记信任（模拟 dsh-wechat / ilink 这类不注册身份服务的插件）。 */
  async function enableTrustedWechat(): Promise<void> {
    await service.setQqLinkage({
      wechat: {
        mode: 'off',
        writeMode: 'inbox-only',
        allowTools: true,
        trustMarkersAsOwner: true,
        markers: markers({ presets: ['wechat-bot'] }),
      },
    })
  }

  it('关闭信任（默认）时，微信会话读不到常驻记忆', async () => {
    await saveSharedMemory()
    await enableWechat()
    const text = captureStandingText(null)
    expect(text({ agent: agentFor('wx-real', { agentPreset: 'wechat-bot' }) })).toBe('')
  })

  it('打开信任后，同一会话能读到 shared 记忆，但仍然看不到桌面私有记忆', async () => {
    await saveSharedMemory()
    await service.save({
      type: 'profile',
      title: '桌面私有',
      summary: '只在桌面可见。',
      tags: [],
      confidence: 'high',
      importance: 80,
      visibility: 'desktop-private',
    })
    await enableTrustedWechat()
    const text = captureStandingText(null)
    const block = text({ agent: agentFor('wx-real', { agentPreset: 'wechat-bot' }) })
    expect(block).toContain('长期记忆')
    expect(block).toContain('后端工程师')
    expect(block).not.toContain('只在桌面可见')
  })

  it('打开信任后，工具可用且写入仍是 wechat-private', async () => {
    await enableTrustedWechat()
    const registered: ToolDefinition[] = []
    const ctx = fakeCtx({
      tools: {
        register: (definition: ToolDefinition) => {
          registered.push(definition)
          return () => undefined
        },
      },
    })
    installTools(ctx, service, service.linkage)
    const save = registered.find((entry) => entry.name === 'memory_save')
    if (save === undefined) throw new Error('memory_save 未注册')
    const result = (await save.execute(
      { title: '微信侧偏好', content: '我更喜欢用命令行而不是图形界面。', type: 'preference' },
      { agent: agentFor('wx-trusted-save', { agentPreset: 'wechat-bot' }) },
    )) as { id: string }
    await service.confirm(result.id).catch(() => undefined)
    const memory = await service.get(result.id)
    expect(memory?.memory.visibility).toBe('wechat-private')
  })

  it('信任只作用于配置了标记的通道：没有微信标记的会话仍然 fail-closed', async () => {
    await saveSharedMemory()
    await enableTrustedWechat()
    const text = captureStandingText(null)
    expect(text({ agent: agentFor('desk-no-service', { agentPreset: 'default' }) })).toBe('')
  })

  it('信任不放宽通道策略：mode=deny 时仍然读不到（策略优先于身份）', async () => {
    await saveSharedMemory()
    await service.setQqLinkage({
      wechat: { mode: 'deny', trustMarkersAsOwner: true, markers: markers({ presets: ['wechat-bot'] }) },
    })
    const text = captureStandingText(null)
    expect(text({ agent: agentFor('wx-trusted-deny', { agentPreset: 'wechat-bot' }) })).toBe('')
  })
})
