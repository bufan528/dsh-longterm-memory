/**
 * 「QQ 接入」页的客户端纯函数：插件清单判定 + 只读探测结论的交叉修正。
 *
 * 这层测试挡住的是一类诚实性回归：把「404 = 未安装」当成唯一结论、或在插件
 * 清单显示「已安装」时仍然宣称「未安装」。
 *
 * @module tests/unit/qq-channel.test.ts
 */

import { describe, expect, it } from 'vitest'

import {
  classifyOfficialPresence,
  findOfficialPluginRow,
  normalizeInventoryRow,
  setPluginInventoryBridge,
  type OfficialPresence,
  type PluginInventoryRow,
} from '../../src/client/host-inventory.js'
import {
  OFFICIAL_BIND_ROUTE,
  probeOfficialChannel,
  probeWechatChannel,
  probeWechatChannelDetailed,
  refineOutcome,
  resolveWechatBridge,
  wechatMatcher,
  type QqProbeOutcome,
} from '../../src/client/qq-channel.js'
import { DEFAULT_BRIDGE } from '../../src/shared/qq-linkage.js'

function row(overrides: Partial<PluginInventoryRow> = {}): PluginInventoryRow {
  return { moduleName: '@tencent-connect/dsh-qqbot', entryId: 'im-qqbot', enabled: true, phase: 'active', ...overrides }
}

function notLoaded(evidenceParams: Record<string, string | number> = { route: '/qqbot/im-qqbot/bind' }): QqProbeOutcome {
  return {
    kind: 'not-loaded',
    route: '/qqbot/im-qqbot/bind',
    phase: null,
    appId: null,
    httpStatus: 404,
    evidenceKey: 'qq.probe.evidence.notLoaded',
    evidenceParams,
    at: '2026-10-27T00:00:00.000Z',
  }
}

function presence(overrides: Partial<OfficialPresence> = {}): OfficialPresence {
  return { available: true, state: 'absent', row: null, note: '宿主插件清单中没有该插件。', ...overrides }
}

describe('plugin inventory bridge', () => {
  it('normalizes the known host entry shapes and ignores unknown keys', () => {
    expect(normalizeInventoryRow({ moduleName: '@tencent-connect/dsh-qqbot', enabled: true, fiberPhase: 'active' })).toEqual({
      moduleName: '@tencent-connect/dsh-qqbot',
      entryId: null,
      enabled: true,
      phase: 'active',
    })
    expect(normalizeInventoryRow({ moduleSpecifier: 'dsh-x', id: 'im-qqbot', phase: 'failed' })).toEqual({
      moduleName: 'dsh-x',
      entryId: 'im-qqbot',
      enabled: null,
      phase: 'failed',
    })
    // 读不到模块名也读不到 entry id 时，这一行没有信息量，直接丢弃。
    expect(normalizeInventoryRow({ enabled: true })).toBeNull()
    expect(normalizeInventoryRow(null)).toBeNull()
    expect(normalizeInventoryRow([])).toBeNull()
  })

  it('finds the official plugin by package name, entry id, then substring', () => {
    expect(findOfficialPluginRow([row()])?.entryId).toBe('im-qqbot')
    expect(findOfficialPluginRow([row({ moduleName: 'another-plugin', entryId: 'im-qqbot' })])).not.toBeNull()
    expect(findOfficialPluginRow([row({ moduleName: 'community/dsh-qqbot-fork', entryId: null })])).not.toBeNull()
    expect(findOfficialPluginRow([row({ moduleName: 'unrelated', entryId: 'other' })])).toBeNull()
  })

  it('classifies absent / disabled / installed from the inventory only', () => {
    expect(classifyOfficialPresence([])).toMatchObject({ state: 'absent', row: null })
    expect(classifyOfficialPresence([row({ enabled: false })])).toMatchObject({ state: 'disabled' })
    expect(classifyOfficialPresence([row()])).toMatchObject({ state: 'installed' })
  })
})

describe('refineOutcome: 404 vs plugin inventory', () => {
  it('keeps "not loaded" and cites the inventory when the plugin is truly absent', () => {
    const refined = refineOutcome(notLoaded(), presence({ state: 'absent' }))
    expect(refined.kind).toBe('not-loaded')
    expect(refined.evidenceKey).toBe('qq.probe.evidence.notInstalledConfirmed')
    expect(refined.evidenceParams['inventory']).toContain('插件清单')
  })

  it('downgrades to "unconfirmed" when the plugin is installed but the route is missing', () => {
    for (const state of ['installed', 'disabled', 'unknown'] as const) {
      const refined = refineOutcome(notLoaded(), presence({ state, row: row({ phase: 'failed' }) }))
      expect(refined.kind).toBe('unknown')
      expect(refined.evidenceKey).toBe('qq.probe.evidence.installedButUnreadable')
      expect(refined.evidenceParams['state']).toBe(state)
      expect(refined.evidenceParams['phase']).toBe('failed')
    }
  })

  it('leaves the outcome untouched when the inventory is unavailable', () => {
    const original = notLoaded()
    expect(refineOutcome(original, presence({ available: false }))).toBe(original)
  })

  it('never rewrites a real 200 outcome', () => {
    const bound: QqProbeOutcome = {
      ...notLoaded({ route: '/qqbot/im-qqbot/bind' }),
      kind: 'bound',
      phase: 'bound',
      appId: '123456',
      httpStatus: 200,
      evidenceKey: 'qq.probe.evidence.bound',
    }
    expect(refineOutcome(bound, presence({ state: 'absent' }))).toBe(bound)
  })
})

/* ------------------------------------------------- 微信桥接探测（WP-WX） */

/** 一个最小的 fetch 替身：记录调用并按脚本返回。 */
function stubFetch(handler: (url: string) => { status: number; body?: string }): { calls: string[]; restore: () => void } {
  const original = globalThis.fetch
  const calls: string[] = []
  globalThis.fetch = (async (input: unknown) => {
    const url = String(input)
    calls.push(url)
    const { status, body } = handler(url)
    return {
      status,
      text: async () => body ?? '',
    }
  }) as unknown as typeof globalThis.fetch
  return {
    calls,
    restore: () => {
      globalThis.fetch = original
    },
  }
}

describe('probeWechatChannel: 诚实性', () => {
  it('未配置状态路由时不发任何请求，结论是「未配置」而不是「未加载」', async () => {
    const stub = stubFetch(() => ({ status: 404 }))
    try {
      const outcome = await probeWechatChannel(DEFAULT_BRIDGE)
      expect(stub.calls).toEqual([])
      expect(outcome.kind).toBe('unknown')
      expect(outcome.evidenceKey).toBe('wechat.probe.evidence.notConfigured')
      expect(outcome.route).toBe('')
    } finally {
      stub.restore()
    }
  })

  it('外部 URL / 相对路径不会被请求（防 SSRF）', async () => {
    const stub = stubFetch(() => ({ status: 200, body: JSON.stringify({ phase: 'bound' }) }))
    try {
      for (const bad of ['https://evil.example/status', '//evil.example/status', 'wechatbot/status', '/x?a=1']) {
        const outcome = await probeWechatChannel({ ...DEFAULT_BRIDGE, statusRoute: bad })
        expect(outcome.kind).toBe('unknown')
        expect(outcome.evidenceKey).toBe('wechat.probe.evidence.notConfigured')
      }
      expect(stub.calls).toEqual([])
    } finally {
      stub.restore()
    }
  })

  it('已配置路由时只发一条同源 GET，并按 phase 得出结论', async () => {
    const stub = stubFetch(() => ({ status: 200, body: JSON.stringify({ phase: 'bound', appId: 'wx123' }) }))
    try {
      const outcome = await probeWechatChannel({ ...DEFAULT_BRIDGE, statusRoute: '/wechatbot/status' })
      expect(stub.calls).toEqual(['/wechatbot/status'])
      expect(outcome.kind).toBe('bound')
      expect(outcome.appId).toBe('wx123')
      expect(outcome.evidenceKey).toBe('wechat.probe.evidence.bound')
    } finally {
      stub.restore()
    }
  })

  it('404 归为未加载，且依据文案是微信前缀（不会借用 QQ 的文案）', async () => {
    const stub = stubFetch(() => ({ status: 404 }))
    try {
      const outcome = await probeWechatChannel({ ...DEFAULT_BRIDGE, statusRoute: '/wechatbot/status' })
      expect(outcome.kind).toBe('not-loaded')
      expect(outcome.evidenceKey).toBe('wechat.probe.evidence.notLoaded')
    } finally {
      stub.restore()
    }
  })

  it('QQ 探测仍然走官方路由与 qq 前缀（回归）', async () => {
    const stub = stubFetch(() => ({ status: 404 }))
    try {
      const outcome = await probeOfficialChannel()
      expect(stub.calls).toEqual([OFFICIAL_BIND_ROUTE])
      expect(outcome.evidenceKey).toBe('qq.probe.evidence.notLoaded')
    } finally {
      stub.restore()
    }
  })
})

describe('wechatMatcher / probeWechatChannelDetailed', () => {
  it('包名与 entry 都为空时没有可核对的对象', () => {
    expect(wechatMatcher(DEFAULT_BRIDGE)).toBeNull()
    expect(wechatMatcher({ ...DEFAULT_BRIDGE, statusRoute: '/x' })).toBeNull()
  })

  it('只填 entry 时也参与清单核对', () => {
    expect(wechatMatcher({ ...DEFAULT_BRIDGE, entryId: 'im-wechatbot' })).toEqual({ entryId: 'im-wechatbot' })
  })

  it('未配置桥接时不伪造清单结论，presence 明确写「未配置」', async () => {
    const stub = stubFetch(() => ({ status: 404 }))
    try {
      const probe = await probeWechatChannelDetailed(DEFAULT_BRIDGE)
      expect(probe.outcome.evidenceKey).toBe('wechat.probe.evidence.notConfigured')
      expect(probe.presence.available).toBe(false)
      expect(probe.presence.note).toContain('未配置')
    } finally {
      stub.restore()
    }
  })

  it('404 且清单不可用时保留「未加载」，不追加清单结论', async () => {
    const stub = stubFetch(() => ({ status: 404 }))
    try {
      const probe = await probeWechatChannelDetailed({ ...DEFAULT_BRIDGE, statusRoute: '/wechatbot/status' })
      expect(probe.outcome.kind).toBe('not-loaded')
      expect(probe.outcome.evidenceKey).toBe('wechat.probe.evidence.notLoaded')
      expect(probe.presence.available).toBe(false)
    } finally {
      stub.restore()
    }
  })
})

/* -------------------------------------------- 已知微信 bot 预设与自动识别 */

function installInventory(rows: PluginInventoryRow[] | null): void {
  setPluginInventoryBridge(
    rows === null
      ? { available: false, note: '宿主未暴露 pluginInventory Remote。', list: async () => [] }
      : { available: true, note: '', list: async () => rows },
  )
}

describe('resolveWechatBridge: 自动识别已知微信 bot', () => {
  it('清单里有 dsh-wechat → 用它的包名、entry 与状态路由', async () => {
    installInventory([
      { moduleName: 'dsh-wechat', entryId: 'dsh-wechat', enabled: true, phase: 'active' },
    ])
    try {
      const { resolved, presence } = await resolveWechatBridge(DEFAULT_BRIDGE)
      expect(resolved.presetId).toBe('dsh-wechat')
      expect(resolved.statusRoute).toBe('/wechat/api/status')
      expect(resolved.phaseAliases['logged-in']).toBe('bound')
      expect(presence.state).toBe('installed')
    } finally {
      installInventory(null)
    }
  })

  it('清单里只有 mindlink → 用 connection.state 与 account.userId', async () => {
    installInventory([
      { moduleName: '@mindlink-ai/dsh-wechat-bot', entryId: 'wechat-bot', enabled: true, phase: 'active' },
    ])
    try {
      const { resolved } = await resolveWechatBridge(DEFAULT_BRIDGE)
      expect(resolved.presetId).toBe('mindlink-wechat-bot')
      expect(resolved.phasePath).toBe('connection.state')
      expect(resolved.accountPath).toBe('account.userId')
    } finally {
      installInventory(null)
    }
  })

  it('清单里只有「无状态路由」的插件 → 解析成功但路由为空（只能靠清单判断）', async () => {
    installInventory([
      { moduleName: 'dsh-channel-wechat-ilink', entryId: 'wechat-channel', enabled: true, phase: 'active' },
    ])
    try {
      const { resolved, presence } = await resolveWechatBridge(DEFAULT_BRIDGE)
      expect(resolved.presetId).toBe('dsh-channel-wechat-ilink')
      expect(resolved.statusRoute).toBe('')
      expect(presence.state).toBe('installed')
      const probe = await probeWechatChannelDetailed(DEFAULT_BRIDGE)
      expect(probe.outcome.evidenceKey).toBe('wechat.probe.evidence.notConfigured')
    } finally {
      installInventory(null)
    }
  })

  it('清单为空 → 回落到手填字段，且结论如实说「没认出已知插件」', async () => {
    installInventory([])
    try {
      const { resolved, presence } = await resolveWechatBridge(DEFAULT_BRIDGE)
      expect(resolved.presetId).toBe('')
      expect(presence.state).toBe('unknown')
      expect(presence.note).toContain('没有已知的微信 bot 插件')
    } finally {
      installInventory(null)
    }
  })

  it('显式指定预设时不再依赖清单，使用该预设的路由', async () => {
    installInventory(null)
    const { resolved } = await resolveWechatBridge({ ...DEFAULT_BRIDGE, preset: 'dsh-wechat' })
    expect(resolved.presetId).toBe('dsh-wechat')
    expect(resolved.statusRoute).toBe('/wechat/api/status')
  })

  it('preset: "" 走手动模式，完全使用填写的字段', async () => {
    installInventory([{ moduleName: 'dsh-wechat', entryId: 'dsh-wechat', enabled: true, phase: 'active' }])
    try {
      const { resolved } = await resolveWechatBridge({
        preset: '',
        packageName: 'my-bot',
        entryId: 'my-entry',
        statusRoute: '/my/status',
      })
      expect(resolved.presetId).toBe('')
      expect(resolved.statusRoute).toBe('/my/status')
      expect(resolved.phaseAliases).toEqual({})
    } finally {
      installInventory(null)
    }
  })
})

describe('probe: 各插件的状态词表', () => {
  it('dsh-wechat 的 logged-in → 已绑定（而不是「无法确认」）', async () => {
    const stub = stubFetch((url) =>
      url === '/wechat/api/status'
        ? { status: 200, body: JSON.stringify({ phase: 'logged-in', botId: 'bot-9' }) }
        : { status: 404 },
    )
    try {
      installInventory([{ moduleName: 'dsh-wechat', entryId: 'dsh-wechat', enabled: true, phase: 'active' }])
      const probe = await probeWechatChannelDetailed(DEFAULT_BRIDGE)
      expect(probe.outcome.kind).toBe('bound')
      expect(probe.outcome.appId).toBe('bot-9')
      expect(probe.outcome.phase).toBe('logged-in')
    } finally {
      installInventory(null)
      stub.restore()
    }
  })

  it('dsh-wechat 的 scaned → 已加载未绑定', async () => {
    const stub = stubFetch(() => ({ status: 200, body: JSON.stringify({ phase: 'scaned' }) }))
    try {
      const outcome = await probeWechatChannelDetailed({
        preset: 'dsh-wechat',
        packageName: '',
        entryId: '',
        statusRoute: '',
      })
      expect(outcome.outcome.kind).toBe('unbound')
      expect(outcome.outcome.phase).toBe('scaned')
    } finally {
      stub.restore()
    }
  })

  it('mindlink 的 connection.state=online → 已绑定', async () => {
    const stub = stubFetch(() => ({
      status: 200,
      body: JSON.stringify({ connection: { state: 'online' }, account: { userId: 'u-1' } }),
    }))
    try {
      const probe = await probeWechatChannelDetailed({
        preset: 'mindlink-wechat-bot',
        packageName: '',
        entryId: '',
        statusRoute: '',
      })
      expect(probe.outcome.kind).toBe('bound')
      expect(probe.outcome.appId).toBe('u-1')
    } finally {
      stub.restore()
    }
  })

  it('词表里没有的状态值仍然如实说「无法确认」', async () => {
    const stub = stubFetch(() => ({ status: 200, body: JSON.stringify({ phase: 'weird-state' }) }))
    try {
      const probe = await probeWechatChannelDetailed({
        preset: 'dsh-wechat',
        packageName: '',
        entryId: '',
        statusRoute: '',
      })
      expect(probe.outcome.kind).toBe('unknown')
      expect(probe.outcome.evidenceKey).toBe('wechat.probe.evidence.unknownPhase')
    } finally {
      stub.restore()
    }
  })
})
