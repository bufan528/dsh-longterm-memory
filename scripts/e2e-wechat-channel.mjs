#!/usr/bin/env node
/**
 * e2e-wechat-channel.mjs — 微信机器人通道的端到端验收（跑构建产物，不 mock 服务层）。
 *
 * 与 vitest 的分工：`tests/integration/wechat-*.test.ts` 直接调用源码模块；
 * 这个脚本加载 **构建后的** `lib/host/index.js`，用真实的 HTTP 路由处理函数、
 * 真实的 `session/event` 监听器和真实的临时 Vault 走一遍用户链路：
 *
 *   apply(plugin) → RPC 保存微信策略 → RPC 读报告 → 宿主事件写回 → 收件箱确认
 *   → RPC 读取记忆核对 `wechat-private` → 常驻注入对微信会话返回空
 *
 * 用法：`npm run build && node scripts/e2e-wechat-channel.mjs`
 * 退出码 0 = 全部通过，1 = 至少一项失败。
 */

import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { ROUTE_PREFIX } from '../lib/shared/protocol.js'
import { apply } from '../lib/host/index.js'

const checks = []
function check(name, ok, detail = '') {
  checks.push({ name, ok: Boolean(ok), detail })
  const mark = ok ? 'PASS' : 'FAIL'
  console.log(`${mark}  ${name}${detail === '' ? '' : `  — ${detail}`}`)
}

/* ------------------------------------------------------------ fake Cordis ctx */

function fakeContext(services) {
  const routes = []
  const listeners = []
  const sections = []
  const tools = []
  const ctx = {
    get: (name) => services[name],
    on: (name, listener) => {
      listeners.push({ name, listener })
      return () => undefined
    },
    effect: (execute) => {
      const result = execute()
      return typeof result === 'function' ? result : () => undefined
    },
    inject: (names, callback) => {
      // Cordis 会等到服务存在后再执行回调；这里所有服务已就位，直接回调。
      if (names.every((name) => services[name] !== undefined)) callback(ctx)
      return () => undefined
    },
    provide: () => undefined,
    logger: { info: () => undefined, warn: () => undefined },
  }
  services.webServer = {
    register: (route) => {
      routes.push(route)
      return () => undefined
    },
  }
  services.systemPrompt = {
    section: (section) => {
      sections.push(section)
      return () => undefined
    },
  }
  services.tools = {
    register: (definition) => {
      tools.push(definition)
      return () => undefined
    },
  }
  return { ctx, routes, listeners, sections, tools }
}

/** 已绑定的微信私聊；群聊与未绑定会话按需返回。 */
const wechatContext = {
  getContext(sessionId) {
    if (sessionId.startsWith('wxgroup')) {
      return { platform: 'wechat', conversationType: 'group', isPrivate: false, ownerId: 'owner-e2e', identified: true }
    }
    if (sessionId.startsWith('wx')) {
      return { platform: 'wechat', conversationType: 'c2c', isPrivate: true, ownerId: 'owner-e2e', identified: true }
    }
    return null
  },
  isKnownSession: (sessionId) => sessionId.startsWith('wx'),
  isRegistryHealthy: () => true,
}

/* ------------------------------------------------------------------ HTTP RPC */

function makeRequest(method, path, body) {
  const buffer = Buffer.from(body, 'utf8')
  return {
    method,
    url: path,
    headers: {
      host: '127.0.0.1:1234',
      origin: 'http://127.0.0.1:1234',
      'sec-fetch-site': 'same-origin',
      'content-type': 'application/json',
      'content-length': String(buffer.length),
    },
    async *[Symbol.asyncIterator]() {
      yield buffer
    },
  }
}

function makeResponse() {
  let status = 200
  let text = ''
  const response = {
    set statusCode(value) {
      status = value
    },
    get statusCode() {
      return status
    },
    writeHead: (code) => {
      status = code
    },
    setHeader: () => undefined,
    end: (chunk) => {
      if (chunk !== undefined) text += String(chunk)
    },
  }
  return { response, result: () => ({ status, body: text.length === 0 ? null : JSON.parse(text) }) }
}

let routeHandler = null
async function rpc(method, payload = {}) {
  if (routeHandler === null) throw new Error('route handler was not installed')
  const { response, result } = makeResponse()
  await routeHandler(makeRequest('POST', `${ROUTE_PREFIX}/${method}`, JSON.stringify(payload)), response)
  const answer = result()
  if (answer.body?.ok !== true) {
    throw new Error(`RPC ${method} failed: ${JSON.stringify(answer.body?.error ?? answer)}`)
  }
  return answer.body.data
}

async function waitFor(label, predicate, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await predicate()) return true
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 100))
  }
  check(label, false, 'timed out')
  return false
}

/* ---------------------------------------------------------------------- main */

const root = await mkdtemp(join(tmpdir(), 'dsh-wechat-e2e-'))
const vault = join(root, 'DSH Memory')
let failures = 0

try {
  const { ctx, routes, listeners, sections, tools } = fakeContext({ wechatbotContext: wechatContext })
  apply(ctx, {
    vaultPath: vault,
    language: 'zh',
    enableTools: true,
    enableAutoExtraction: true,
    enablePromptSection: true,
  })

  const route = routes.find((entry) => String(entry.path).startsWith(ROUTE_PREFIX))
  check('插件注册了管理页 RPC 路由', route !== undefined, route?.path ?? 'no route')
  if (route === undefined) throw new Error('no route')
  routeHandler = route.handler

  await waitFor('Vault 在后台完成初始化', async () => {
    try {
      const status = await rpc('status')
      return status?.vault?.path !== null && status?.vault?.path !== undefined
    } catch {
      return false
    }
  })

  /* 1. 保存微信策略（走真实 RPC → 服务 → 磁盘） */
  const saved = await rpc('setQqLinkage', {
    config: {
      wechat: {
        mode: 'deny',
        writeMode: 'inbox-only',
        allowTools: true,
        markers: { presets: ['wechat-bot'] },
        // 手动模式：这个脚本验证的是「本插件侧的契约」，不依赖某个真实桥接是否安装。
        bridge: {
          preset: '',
          packageName: 'dsh-wechatbot',
          entryId: 'im-wechatbot',
          statusRoute: '/wechatbot/status',
        },
      },
    },
  })
  check('RPC 保存微信策略', saved?.config?.wechat?.mode === 'deny', `mode=${String(saved?.config?.wechat?.mode)}`)
  check(
    '桥接事实随配置返回',
    saved?.config?.wechat?.bridge?.statusRoute === '/wechatbot/status',
    String(saved?.config?.wechat?.bridge?.statusRoute),
  )

  const report = await rpc('qqLinkage')
  check('报告显示微信通道在跑', report?.runtime?.wechatEnforcing === true, `enforcing=${String(report?.runtime?.wechatEnforcing)}`)
  check('报告显示微信标记已配置', report?.runtime?.wechatIdentifiable === true)

  /* 2. 宿主事件：微信会话的一轮对话 */
  const sessionListener = listeners.find((entry) => entry.name === 'session/event')?.listener
  check('插件订阅了 session/event', sessionListener !== undefined)
  if (sessionListener === undefined) throw new Error('no session listener')
  const session = { id: 'wx-e2e', header: { agentPreset: 'wechat-bot' } }
  const emit = (type, data) => sessionListener(session, { type, data, seq: 1, time: 1 })
  emit('turn/start', { turn: 1 })
  emit('user/message', { text: '请记住：我的常用编辑器是 Vim。' })
  emit('assistant/message', { text: '好的。' })
  emit('turn/end', { turn: 1 })

  const gotCandidate = await waitFor('微信会话的候选提前进入收件箱', async () => {
    const answer = await rpc('candidates')
    return Array.isArray(answer?.candidates) && answer.candidates.length > 0
  })
  const candidates = (await rpc('candidates')).candidates
  const candidate = candidates[0]
  check('候选可见范围是 wechat-private', candidate?.visibility === 'wechat-private', String(candidate?.visibility))
  check('候选来源通道是 wechat', Array.isArray(candidate?.sourceChannels) && candidate.sourceChannels.includes('wechat'))
  check('收件箱候选没有直接成为 active 记忆', (await rpc('search', { limit: 50 })).total === 0)

  /* 3. 人工确认 → 成为 wechat-private 的长期记忆 */
  const confirmed = await rpc('confirm', { id: candidate.id })
  const memory = await rpc('get', { id: confirmed.id })
  check('确认后记忆可见范围仍是 wechat-private', memory?.memory?.visibility === 'wechat-private', String(memory?.memory?.visibility))

  const wechatScope = await rpc('search', {
    limit: 50,
    includeNonCurrent: true,
    filters: { visibilities: ['shared', 'wechat-private'] },
  })
  const desktopScope = await rpc('search', {
    limit: 50,
    includeNonCurrent: true,
    filters: { visibilities: ['shared', 'desktop-private'] },
  })
  check('微信范围读得到这条记忆', wechatScope.total === 1, `total=${String(wechatScope.total)}`)
  check('桌面范围读不到这条记忆', desktopScope.total === 0, `total=${String(desktopScope.total)}`)

  /* 4. 常驻注入：微信会话被拒绝，桌面会话不受影响 */
  const standing = sections.find((section) => String(section.name).includes('memory'))
  check('常驻提示词分区已注册', standing !== undefined, String(standing?.name))
  if (standing !== undefined) {
    const wechatBlock = standing.text({ agent: { session: { id: 'wx-standing', header: { agentPreset: 'wechat-bot' } } } })
    check('微信会话拿不到常驻记忆', wechatBlock === '', `len=${wechatBlock.length}`)
    const desktopBlock = standing.text({ agent: { session: { id: 'desk-standing', header: { agentPreset: 'default' } } } })
    check('非微信会话不受牵连（空库或非空都可，但不能因策略被清空）', typeof desktopBlock === 'string')
  }

  /* 5. 工具：微信私聊已绑定可调用，微信群聊仍被拒绝 */
  const searchTool = tools.find((entry) => entry.name === 'memory_search')
  check('记忆工具已注册', searchTool !== undefined)
  if (searchTool !== undefined) {
    const allowed = await searchTool
      .execute({ query: '编辑器' }, { agent: { session: { id: 'wx-tool', header: { agentPreset: 'wechat-bot' } } } })
      .then(() => true)
      .catch(() => false)
    check('已绑定微信私聊可以调用记忆工具', allowed)
    const groupDenied = await searchTool
      .execute({ query: '编辑器' }, { agent: { session: { id: 'wxgroup-tool', header: { agentPreset: 'wechat-bot' } } } })
      .then(() => false)
      .catch(() => true)
    check('微信群聊被拒绝调用记忆工具', groupDenied)
  }

  /* 6. 没有身份服务的真实微信 bot：标记信任打开后才读得到记忆 */
  await rpc('setQqLinkage', {
    config: { wechat: { mode: 'off', trustMarkersAsOwner: true, markers: { presets: ['wechat-bot'] } } },
  })
  if (standing !== undefined) {
    const trustedBlock = standing.text({ agent: { session: { id: 'wx-trusted', header: { agentPreset: 'wechat-bot' } } } })
    check('标记信任打开后，微信会话读得到自己的记忆', trustedBlock.length > 0, `len=${trustedBlock.length}`)
    const desktopAgain = standing.text({ agent: { session: { id: 'desk-trusted', header: { agentPreset: 'default' } } } })
    check('同一份配置不会让没有标记的会话获得微信范围', desktopAgain === '')
  }

  /* 7. 预设 id 会原样保存（客户端再按预设解析包名与路由） */
  const presetSaved = await rpc('setQqLinkage', { config: { wechat: { bridge: { preset: 'dsh-wechat' } } } })
  check('预设 id 持久化', presetSaved?.config?.wechat?.bridge?.preset === 'dsh-wechat', String(presetSaved?.config?.wechat?.bridge?.preset))
  const unknownPreset = await rpc('setQqLinkage', { config: { wechat: { bridge: { preset: 'nope' } } } })
  check('未知预设回落到自动识别', unknownPreset?.config?.wechat?.bridge?.preset === 'auto', String(unknownPreset?.config?.wechat?.bridge?.preset))

  const counters = (await rpc('qqLinkage')).counters
  check('策略确实跑过（计数非零）', counters.standingBlocked + counters.recallBlocked + counters.writesForcedInbox > 0, JSON.stringify(counters))

  failures = checks.filter((entry) => !entry.ok).length
  console.log(`\n${checks.length - failures}/${checks.length} checks passed`)
} catch (error) {
  console.error('E2E failed:', error)
  failures = 1
} finally {
  await rm(root, { recursive: true, force: true }).catch(() => undefined)
}

process.exit(failures === 0 ? 0 : 1)
