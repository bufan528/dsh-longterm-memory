/**
 * Owner 记忆访问 + 统一 Gate 测试（WP-2A-R1：A2/A3/A4 + fail-closed 矩阵）。
 * 每个用例断言实际 ALLOW/DENY，不只断言标签。
 */
import { describe, expect, it } from 'vitest'
import {
  classifySessionProvenance,
  decideByProvenance,
  decideOwnerMemoryAccess,
  requiresOwnerGate,
  type OwnerSourceView,
} from '../../src/shared/owner-access.js'
import { createOwnerGate, sessionIdOfAgent } from '../../src/host/owner-gate.js'

const qqC2cBound: OwnerSourceView = {
  platform: 'qq',
  conversationType: 'c2c',
  isPrivate: true,
  ownerId: 'owner-uuid',
  identified: true,
}

const qqC2cUnbound: OwnerSourceView = {
  platform: 'qq',
  conversationType: 'c2c',
  isPrivate: true,
  ownerId: null,
  identified: true,
}

const qqGroup: OwnerSourceView = {
  platform: 'qq',
  conversationType: 'group',
  isPrivate: false,
  ownerId: 'owner-uuid',
  identified: true,
}

const liveTrustedPc: OwnerSourceView = {
  platform: 'desktop',
  conversationType: 'c2c',
  isPrivate: true,
  ownerId: null,
  identified: true,
}

describe('decideOwnerMemoryAccess matrix', () => {
  it('missing provenance → DENY', () => {
    expect(decideOwnerMemoryAccess(null).allowed).toBe(false)
    expect(decideOwnerMemoryAccess(undefined).allowed).toBe(false)
  })

  it('unknown platform → DENY', () => {
    expect(
      decideOwnerMemoryAccess({
        platform: 'mystery',
        conversationType: 'c2c',
        isPrivate: true,
        ownerId: 'x',
        identified: true,
      }).allowed,
    ).toBe(false)
  })

  it('live trusted PC platforms → ALLOW (positive evidence only)', () => {
    for (const platform of ['desktop', 'pc', 'local', 'trusted-pc']) {
      expect(
        decideOwnerMemoryAccess({
          platform,
          conversationType: 'c2c',
          isPrivate: true,
          ownerId: null,
          identified: true,
        }).allowed,
      ).toBe(true)
    }
  })

  it('QQ group → DENY even if bound', () => {
    expect(decideOwnerMemoryAccess(qqGroup).allowed).toBe(false)
  })

  it('QQ c2c unbound → DENY', () => {
    expect(decideOwnerMemoryAccess(qqC2cUnbound).allowed).toBe(false)
  })

  it('QQ c2c bound → ALLOW with ownerId', () => {
    const d = decideOwnerMemoryAccess(qqC2cBound)
    expect(d.allowed).toBe(true)
    expect(d.ownerId).toBe('owner-uuid')
  })

  it('A4: QQ c2c after unbind (ownerId null) → DENY', () => {
    expect(decideOwnerMemoryAccess({ ...qqC2cBound, ownerId: null }).allowed).toBe(false)
  })
})

describe('classifySessionProvenance — R1/R2 fail-closed', () => {
  it('R2: service missing → unknown → DENY (not trusted-pc)', () => {
    const p = classifySessionProvenance({
      serviceAvailable: false,
      source: null,
      knownQqSession: false,
    })
    expect(p.kind).toBe('unknown')
    expect(decideByProvenance(p).allowed).toBe(false)
  })

  it('R1: service on, no source, NOT in registry → unknown → DENY', () => {
    const p = classifySessionProvenance({
      serviceAvailable: true,
      source: null,
      knownQqSession: false,
      registryHealthy: true,
    })
    expect(p.kind).toBe('unknown')
    expect(decideByProvenance(p).allowed).toBe(false)
  })

  it('A3: known QQ, no live source → qq-missing → DENY', () => {
    const p = classifySessionProvenance({
      serviceAvailable: true,
      source: null,
      knownQqSession: true,
      registryHealthy: true,
    })
    expect(p.kind).toBe('qq-missing')
    expect(decideByProvenance(p).allowed).toBe(false)
  })

  it('registry unhealthy + not known → unknown → DENY', () => {
    const p = classifySessionProvenance({
      serviceAvailable: true,
      source: null,
      knownQqSession: false,
      registryHealthy: false,
    })
    expect(p.kind).toBe('unknown')
    expect(decideByProvenance(p).allowed).toBe(false)
  })

  it('registry unhealthy + known (live sources still work) → qq-missing → DENY', () => {
    const p = classifySessionProvenance({
      serviceAvailable: true,
      source: null,
      knownQqSession: true,
      registryHealthy: false,
    })
    expect(p.kind).toBe('qq-missing')
    expect(decideByProvenance(p).allowed).toBe(false)
  })

  it('live qq bound → qq → ALLOW', () => {
    const p = classifySessionProvenance({
      serviceAvailable: true,
      source: qqC2cBound,
      knownQqSession: true,
    })
    expect(p.kind).toBe('qq')
    expect(decideByProvenance(p).allowed).toBe(true)
  })

  it('live qq unbound → qq → DENY', () => {
    const p = classifySessionProvenance({
      serviceAvailable: true,
      source: qqC2cUnbound,
      knownQqSession: true,
    })
    expect(p.kind).toBe('qq')
    expect(decideByProvenance(p).allowed).toBe(false)
  })

  it('live trusted-pc → ALLOW', () => {
    const p = classifySessionProvenance({
      serviceAvailable: true,
      source: liveTrustedPc,
      knownQqSession: false,
    })
    expect(p.kind).toBe('trusted-pc')
    expect(decideByProvenance(p).allowed).toBe(true)
  })

  it('live unknown platform → DENY', () => {
    const p = classifySessionProvenance({
      serviceAvailable: true,
      source: {
        platform: 'weird',
        conversationType: 'c2c',
        isPrivate: true,
        ownerId: null,
        identified: true,
      },
      knownQqSession: false,
    })
    expect(p.kind).toBe('unknown')
    expect(decideByProvenance(p).allowed).toBe(false)
  })
})

describe('requiresOwnerGate — 不存在跳过门禁的 fail-open', () => {
  it('service missing → gate required', () => {
    expect(
      requiresOwnerGate({ serviceAvailable: false, source: null, knownQqSession: false }),
    ).toBe(true)
  })

  it('unregistered session → gate required', () => {
    expect(
      requiresOwnerGate({
        serviceAvailable: true,
        source: null,
        knownQqSession: false,
        registryHealthy: true,
      }),
    ).toBe(true)
  })

  it('known QQ no live → gate required', () => {
    expect(
      requiresOwnerGate({
        serviceAvailable: true,
        source: null,
        knownQqSession: true,
        registryHealthy: true,
      }),
    ).toBe(true)
  })

  it('only live trusted-pc skips gate', () => {
    expect(
      requiresOwnerGate({
        serviceAvailable: true,
        source: liveTrustedPc,
        knownQqSession: false,
      }),
    ).toBe(false)
    expect(
      requiresOwnerGate({
        serviceAvailable: true,
        source: qqC2cBound,
        knownQqSession: true,
      }),
    ).toBe(true)
  })
})

describe('createOwnerGate — A2/A3/A4 实际 ALLOW/DENY', () => {
  function makeCtx(opts: {
    context?: {
      platform: string
      conversationType: string
      isPrivate: boolean
      ownerId: string | null
      identified: boolean
    } | null
    known?: boolean
    registryHealthy?: boolean
    missingService?: boolean
  }) {
    return () =>
      opts.missingService
        ? undefined
        : ({
            getContext: () => opts.context ?? null,
            isKnownQqSession: () => opts.known ?? false,
            isRegistryHealthy: () => opts.registryHealthy ?? true,
          } as never)
  }

  it('A2: unbound qq live → DENY', () => {
    const gate = createOwnerGate(makeCtx({ context: qqC2cUnbound as never, known: true }))
    expect(gate({ sessionId: 's1' }).allowed).toBe(false)
  })

  it('A2: group qq live → DENY', () => {
    const gate = createOwnerGate(makeCtx({ context: qqGroup as never, known: true }))
    expect(gate({ sessionId: 's1' }).allowed).toBe(false)
  })

  it('A2: bound qq live → ALLOW', () => {
    const gate = createOwnerGate(makeCtx({ context: qqC2cBound as never, known: true }))
    const d = gate({ sessionId: 's1' })
    expect(d.allowed).toBe(true)
    expect(d.ownerId).toBe('owner-uuid')
  })

  it('A3: known QQ, live source gone → DENY', () => {
    const gate = createOwnerGate(makeCtx({ context: null, known: true }))
    expect(gate({ sessionId: 's1' }).allowed).toBe(false)
  })

  it('A3: not registered, service on → DENY (not trusted-pc)', () => {
    const gate = createOwnerGate(makeCtx({ context: null, known: false }))
    expect(gate({ sessionId: 'pc-1' }).allowed).toBe(false)
  })

  it('R2: service missing → DENY (no null skip)', () => {
    const gate = createOwnerGate(makeCtx({ missingService: true }))
    const d = gate({ sessionId: 's1' })
    expect(d.allowed).toBe(false)
    expect(d.reason).toContain('服务缺失')
  })

  it('registry unhealthy → DENY', () => {
    const gate = createOwnerGate(makeCtx({ context: null, known: false, registryHealthy: false }))
    expect(gate({ sessionId: 's1' }).allowed).toBe(false)
  })

  it('no sessionId → DENY', () => {
    const gate = createOwnerGate(makeCtx({ context: null, known: false }))
    expect(gate({ sessionId: null }).allowed).toBe(false)
  })

  it('A4: bound then unbound (live ownerId null) → DENY', () => {
    const gate = createOwnerGate(
      makeCtx({ context: { ...qqC2cBound, ownerId: null }, known: true }),
    )
    expect(gate({ sessionId: 's1' }).allowed).toBe(false)
  })

  it('A4: getContext throws → DENY', () => {
    const gate = createOwnerGate(() => {
      return {
        getContext: () => {
          throw new Error('boom')
        },
        isKnownQqSession: () => true,
      } as never
    })
    expect(gate({ sessionId: 's1' }).allowed).toBe(false)
  })

  it('getService throws → DENY', () => {
    const gate = createOwnerGate(() => {
      throw new Error('ctx down')
    })
    expect(gate({ sessionId: 's1' }).allowed).toBe(false)
  })

  it('live trusted-pc → ALLOW', () => {
    const gate = createOwnerGate(makeCtx({ context: liveTrustedPc as never, known: false }))
    expect(gate({ sessionId: 's1' }).allowed).toBe(true)
  })

  it('gate never returns null (no skip path)', () => {
    const cases = [
      createOwnerGate(makeCtx({ missingService: true })),
      createOwnerGate(makeCtx({ context: null, known: false })),
      createOwnerGate(makeCtx({ context: qqC2cBound as never, known: true })),
    ]
    for (const gate of cases) {
      const d = gate({ sessionId: 'x' })
      expect(d).not.toBeNull()
      expect(typeof d.allowed).toBe('boolean')
      expect(typeof d.reason).toBe('string')
    }
  })
})

describe('sessionIdOfAgent', () => {
  it('reads session.id', () => {
    expect(sessionIdOfAgent({ session: { id: 'abc' } })).toBe('abc')
  })
  it('reads header.id fallback', () => {
    expect(sessionIdOfAgent({ session: { header: { id: 'hdr' } } })).toBe('hdr')
  })
  it('null for garbage', () => {
    expect(sessionIdOfAgent(null)).toBeNull()
    expect(sessionIdOfAgent({})).toBeNull()
  })
})

/**
 * 本机信任模式（trustLocalSessions）。
 *
 * 这个开关的存在理由：桌面会话没有 live 来源，常驻注入拿不到按消息的
 * desktop-owner 凭据，于是单人本机安装的桌面会话读不到任何个人记忆。
 * 它只允许补「没有 live 来源」这一格——下面每条「不得放行」的用例，
 * 都是为了让这个开关不能变成「任何情况都放行」。
 */
describe('createOwnerGate — 本机信任模式', () => {
  const noService = () => undefined
  const serviceWithoutSource = {
    getContext: () => null,
    isKnownQqSession: () => false,
    isRegistryHealthy: () => true,
  }
  const knownQqNoLive = {
    getContext: () => null,
    isKnownQqSession: () => true,
    isRegistryHealthy: () => true,
  }
  const brokenRegistry = {
    getContext: () => null,
    isKnownQqSession: () => false,
    isRegistryHealthy: () => false,
  }
  const unknownPlatform = {
    getContext: () => ({
      // 一个本插件不认识的通道：既不是 QQ 也不是微信，不能按「没有通道」处理。
      platform: 'pager',
      conversationType: 'c2c',
      isPrivate: true,
      ownerId: 'x',
      identified: true,
    }),
    isKnownQqSession: () => false,
    isRegistryHealthy: () => true,
  }

  it('默认（关闭）时 PC-only 安装仍然拒绝', () => {
    const gate = createOwnerGate(noService, { qqPersonalMemory: true })
    const decision = gate({ sessionId: 'sess-desktop' })
    expect(decision.allowed).toBe(false)
  })

  it('开启后，无 QQ 服务的本机会话放行到 desktop 通道', () => {
    const gate = createOwnerGate(noService, { qqPersonalMemory: true, trustLocalSessions: true })
    const decision = gate({ sessionId: 'sess-desktop' })
    expect(decision.allowed).toBe(true)
    expect(decision.channel).toBe('desktop')
    // 本机会话没有 QQ Owner 身份：不能伪造出一个 ownerId。
    expect(decision.ownerId).toBeNull()
  })

  it('开启后，无 live 来源且非 QQ 会话的会话放行', () => {
    const gate = createOwnerGate(() => serviceWithoutSource, { qqPersonalMemory: true, trustLocalSessions: true })
    expect(gate({ sessionId: 'sess-desktop' }).allowed).toBe(true)
  })

  it('已知 QQ 会话但 live 来源消失时，开关不得放行（qq-missing）', () => {
    const gate = createOwnerGate(() => knownQqNoLive, { qqPersonalMemory: true, trustLocalSessions: true })
    const decision = gate({ sessionId: 'sess-qq-orphan' })
    expect(decision.allowed).toBe(false)
    expect(decision.reason).toContain('来源')
  })

  it('注册表读取失败时不得放行（unknown 里可能藏着 QQ 会话）', () => {
    const gate = createOwnerGate(() => brokenRegistry, { qqPersonalMemory: true, trustLocalSessions: true })
    expect(gate({ sessionId: 'sess-unknown' }).allowed).toBe(false)
  })

  it('live 来源的平台不可识别时不得放行（那不是「没有通道」）', () => {
    const gate = createOwnerGate(() => unknownPlatform, { qqPersonalMemory: true, trustLocalSessions: true })
    expect(gate({ sessionId: 'sess-pager' }).allowed).toBe(false)
  })

  it('来源对象畸形（有对象但缺 platform）时不得放行', () => {
    // 服务「回答了但不完整」和「什么都没回答」不是一回事：前者是我们不理解的
    // 响应，不能因为开关打开就当成没有通道。
    const malformed = {
      getContext: () => ({}) as never,
      isKnownQqSession: () => false,
      isRegistryHealthy: () => true,
    }
    const gate = createOwnerGate(() => malformed, { qqPersonalMemory: true, trustLocalSessions: true })
    expect(gate({ sessionId: 'sess-malformed' }).allowed).toBe(false)
  })

  it('缺少 sessionId 时不得放行', () => {
    const gate = createOwnerGate(noService, { qqPersonalMemory: true, trustLocalSessions: true })
    expect(gate({ sessionId: null }).allowed).toBe(false)
  })

  it('开关不影响 QQ 群聊的拒绝矩阵', () => {
    const groupSource = {
      getContext: () => ({
        platform: 'qq',
        conversationType: 'group',
        isPrivate: false,
        ownerId: 'owner-uuid',
        identified: true,
      }),
      isKnownQqSession: () => true,
      isRegistryHealthy: () => true,
    }
    const gate = createOwnerGate(() => groupSource, { qqPersonalMemory: true, trustLocalSessions: true })
    expect(gate({ sessionId: 'sess-group' }).allowed).toBe(false)
  })
})

/* ---------------------------------------------------------- 微信通道（WP-WX） */

const wechatC2cBound: OwnerSourceView = {
  platform: 'wechat',
  conversationType: 'c2c',
  isPrivate: true,
  ownerId: 'owner-uuid',
  identified: true,
}

describe('decideOwnerMemoryAccess — 微信通道与 QQ 同一套矩阵', () => {
  it('微信私聊已绑定 → 放行，并返回 wechat 通道', () => {
    const decision = decideOwnerMemoryAccess(wechatC2cBound)
    expect(decision.allowed).toBe(true)
    if (decision.allowed) {
      expect(decision.channel).toBe('wechat')
      expect(decision.ownerId).toBe('owner-uuid')
    }
  })

  it('微信群聊 → 拒绝', () => {
    const decision = decideOwnerMemoryAccess({ ...wechatC2cBound, conversationType: 'group', isPrivate: false })
    expect(decision.allowed).toBe(false)
    expect(decision.reason).toContain('群聊')
  })

  it('微信未绑定 / 未确认 → 拒绝', () => {
    expect(decideOwnerMemoryAccess({ ...wechatC2cBound, ownerId: null }).allowed).toBe(false)
    expect(decideOwnerMemoryAccess({ ...wechatC2cBound, identified: false }).allowed).toBe(false)
  })

  it('classifySessionProvenance 把 wechat 归为 wechat，而不是「平台不可识别」', () => {
    const provenance = classifySessionProvenance({
      serviceAvailable: true,
      source: wechatC2cBound,
      knownQqSession: false,
    })
    expect(provenance.kind).toBe('wechat')
    const decision = decideByProvenance(provenance)
    expect(decision.allowed).toBe(true)
    if (decision.allowed) expect(decision.channel).toBe('wechat')
  })
})

describe('createOwnerGate — 微信身份服务', () => {
  it('只有微信 provider 时，已绑定私聊会话放行到 wechat 通道', () => {
    const wechat = {
      getContext: () => ({
        platform: 'wechat',
        conversationType: 'c2c',
        isPrivate: true,
        ownerId: 'owner-uuid',
        identified: true,
      }),
      isKnownSession: () => true,
      isRegistryHealthy: () => true,
    }
    const gate = createOwnerGate(undefined as never, {
      qqPersonalMemory: true,
      getWechatContextService: () => wechat,
    })
    const decision = gate({ sessionId: 'sess-wx' })
    expect(decision.allowed).toBe(true)
    if (decision.allowed) expect(decision.channel).toBe('wechat')
  })

  it('QQ 与微信 provider 同时存在时，各自的会话按各自的来源判定', () => {
    const qq = {
      getContext: (sessionId: string) =>
        sessionId === 'sess-qq'
          ? { platform: 'qq', conversationType: 'c2c', isPrivate: true, ownerId: 'o1', identified: true }
          : null,
      isKnownQqSession: (sessionId: string) => sessionId === 'sess-qq',
      isRegistryHealthy: () => true,
    }
    const wechat = {
      getContext: (sessionId: string) =>
        sessionId === 'sess-wx'
          ? { platform: 'wechat', conversationType: 'c2c', isPrivate: true, ownerId: 'o2', identified: true }
          : null,
      isKnownSession: (sessionId: string) => sessionId === 'sess-wx',
      isRegistryHealthy: () => true,
    }
    const gate = createOwnerGate(() => qq, {
      qqPersonalMemory: true,
      getWechatContextService: () => wechat,
    })
    const qqDecision = gate({ sessionId: 'sess-qq' })
    const wechatDecision = gate({ sessionId: 'sess-wx' })
    expect(qqDecision.allowed).toBe(true)
    expect(wechatDecision.allowed).toBe(true)
    if (qqDecision.allowed) expect(qqDecision.channel).toBe('qq')
    if (wechatDecision.allowed) expect(wechatDecision.channel).toBe('wechat')
  })

  it('微信会话没有 live 来源但登记过 → 拒绝（不是本机会话）', () => {
    const wechat = {
      getContext: () => null,
      isKnownSession: () => true,
      isRegistryHealthy: () => true,
    }
    const gate = createOwnerGate(undefined as never, {
      qqPersonalMemory: true,
      trustLocalSessions: true,
      getWechatContextService: () => wechat,
    })
    const decision = gate({ sessionId: 'sess-wx-orphan' })
    expect(decision.allowed).toBe(false)
    expect(decision.reason).toContain('来源')
  })
})

/* --------------------------------- 微信 bot：没有身份服务时的标记信任（可选） */

describe('createOwnerGate — 微信 bot 的标记信任', () => {
  it('显式信任 wechat 标记且没有身份服务 → 放行到 wechat 通道（ownerId 为空）', () => {
    const gate = createOwnerGate(undefined as never, {
      qqPersonalMemory: true,
      trustMarkerChannels: () => ['wechat'],
    })
    const decision = gate({ sessionId: 'wx-marker', channelHint: 'wechat' })
    expect(decision.allowed).toBe(true)
    if (decision.allowed) {
      expect(decision.channel).toBe('wechat')
      // 标记信任没有账号级身份：不得伪造一个 ownerId。
      expect(decision.ownerId).toBeNull()
    }
  })

  it('默认（不信任）时同样的会话仍然拒绝', () => {
    const gate = createOwnerGate(undefined as never, { qqPersonalMemory: true })
    expect(gate({ sessionId: 'wx-marker', channelHint: 'wechat' }).allowed).toBe(false)
  })

  it('信任列表只有 wechat 时，qq 标记不被采信', () => {
    const gate = createOwnerGate(undefined as never, {
      qqPersonalMemory: true,
      trustMarkerChannels: () => ['wechat'],
    })
    expect(gate({ sessionId: 'qq-marker', channelHint: 'qq' }).allowed).toBe(false)
  })

  it('有 live 来源时不被标记信任绕过：微信群聊仍然拒绝', () => {
    const groupService = {
      getContext: () => ({
        platform: 'wechat',
        conversationType: 'group',
        isPrivate: false,
        ownerId: 'owner-uuid',
        identified: true,
      }),
      isKnownSession: () => true,
      isRegistryHealthy: () => true,
    }
    const gate = createOwnerGate(() => groupService, {
      qqPersonalMemory: true,
      trustMarkerChannels: () => ['wechat'],
    })
    const decision = gate({ sessionId: 'wx-marker-group', channelHint: 'wechat' })
    expect(decision.allowed).toBe(false)
    expect(decision.reason).toContain('群聊')
  })

  it('已知会话但 live 来源消失 → 标记信任不放行（qq-missing 语义不变）', () => {
    const orphan = {
      getContext: () => null,
      isKnownSession: () => true,
      isRegistryHealthy: () => true,
    }
    const gate = createOwnerGate(() => orphan, {
      qqPersonalMemory: true,
      trustMarkerChannels: () => ['wechat'],
    })
    expect(gate({ sessionId: 'wx-orphan', channelHint: 'wechat' }).allowed).toBe(false)
  })
})
