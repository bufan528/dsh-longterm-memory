/**
 * 插件配置里的通道块（`qqLinkage.wechat`）：解析形状与「一个笔误不能拖垮整块配置」。
 *
 * 配置来自用户手写的 `cordis.patch.yml`，因此这里只做形状校验：非法状态路由在
 * 归一化时被丢弃，而管理页保存走的是更严格的 `validateQqLinkagePatch`。
 *
 * @module tests/unit/config-channel.test
 */

import { describe, expect, it } from 'vitest'

import { resolveConfig } from '../../src/host/config.js'

describe('resolveConfig: qqLinkage.wechat', () => {
  it('接受完整的微信通道块，无告警', () => {
    const { settings, warnings } = resolveConfig({
      qqLinkage: {
        mode: 'deny-qq',
        wechat: {
          mode: 'deny',
          writeMode: 'direct',
          allowTools: true,
          markers: { presets: ['wechat-bot'] },
          bridge: { packageName: 'dsh-wechatbot', entryId: 'im-wechatbot', statusRoute: '/wechatbot/status' },
        },
      },
    })
    expect(warnings).toEqual([])
    const wechat = settings.qqLinkage?.wechat
    expect(wechat?.mode).toBe('deny')
    expect(wechat?.writeMode).toBe('direct')
    expect(wechat?.allowTools).toBe(true)
    expect(wechat?.markers?.presets).toEqual(['wechat-bot'])
    expect(wechat?.bridge?.statusRoute).toBe('/wechatbot/status')
  })

  it('接受旧的 deny-qq 写法（归一化时按 deny 处理）', () => {
    const { settings, warnings } = resolveConfig({ qqLinkage: { wechat: { mode: 'deny-qq' } } })
    expect(warnings).toEqual([])
    expect(settings.qqLinkage?.wechat?.mode).toBe('deny-qq')
  })

  it('微信块里的未知字段只丢这一块，其余配置照常生效', () => {
    const { settings, warnings } = resolveConfig({
      vaultPath: '/tmp/vault',
      qqLinkage: { wechat: { mode: 'deny', mystery: true } },
    })
    expect(warnings.join('\n')).toContain('qqLinkage 配置无效')
    // 嵌套块无效不能让 vaultPath 一起失效。
    expect(settings.vaultPath).toBe('/tmp/vault')
    expect(settings.qqLinkage).toBeUndefined()
    // 联动配置缺失时，运行时会用默认值（两个通道都是 off），不会放宽策略。
  })

  it('非法状态路由不影响解析结果，由归一化负责丢弃', () => {
    const { settings, warnings } = resolveConfig({
      qqLinkage: { wechat: { mode: 'deny', bridge: { statusRoute: 'https://evil.example' } } },
    })
    expect(warnings).toEqual([])
    expect(settings.qqLinkage?.wechat?.bridge?.statusRoute).toBe('https://evil.example')
  })
})

describe('resolveConfig: 桥接预设与标记信任', () => {
  it('接受 preset 与 trustMarkersAsOwner', () => {
    const { settings, warnings } = resolveConfig({
      qqLinkage: { wechat: { trustMarkersAsOwner: true, bridge: { preset: 'dsh-wechat' } } },
    })
    expect(warnings).toEqual([])
    expect(settings.qqLinkage?.wechat?.bridge?.preset).toBe('dsh-wechat')
    expect(settings.qqLinkage?.wechat?.trustMarkersAsOwner).toBe(true)
  })

  it('preset 不是字符串时只丢这一块，其余配置保留', () => {
    const { settings, warnings } = resolveConfig({
      vaultPath: '/tmp/vault',
      qqLinkage: { wechat: { bridge: { preset: 42 } } },
    })
    expect(warnings.join('\n')).toContain('qqLinkage 配置无效')
    expect(settings.vaultPath).toBe('/tmp/vault')
  })
})
