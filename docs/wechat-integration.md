# 微信机器人接入与长期记忆联动

> 一句话定位：本插件的「聊天接入」页把**微信 bot** 当作与 QQ 并列的第二个外部通道：
> 同一套策略引擎、同一套 Owner 门禁、同一套收件箱流程。本插件**不实现微信协议**；
> 它认识几个真实存在的 DSH 微信 bot 插件（自动识别包名/状态路由/状态词表），
> 也允许手填任意桥接。

本文与 [`docs/qq-integration.md`](qq-integration.md) 是姊妹篇：QQ 侧的协议事实、
官方插件能力边界、凭据落盘等结论不在这里重复。两者的共同抽象见
[`src/shared/qq-linkage.ts`](../src/shared/qq-linkage.ts)。

---

## 0. 结论速览

| # | 结论 | 依据 |
|---|---|---|
| 1 | 微信通道与 QQ 通道**共用一套判定**（`classifyProvenance` / `decideRead` / `decideWrite` / `decideTools`），各自一份策略 | `src/shared/qq-linkage.ts` |
| 2 | 微信会话的识别同样**只能**靠你声明的 `origin` / `agentPreset` / `cwd` 标记；没声明就是「未识别」 | 同上 `classifyProvenance` |
| 3 | 本插件**不带任何微信协议实现**：不登录、不扫码、不建长连接、不发消息 | 本页与 `src/host` 全部代码 |
| 4 | 桥接默认**自动识别**：从宿主插件清单里认出已安装的已知微信 bot，用它们各自的状态路由与状态词表；未装/未配置时显示「未配置」，不是「未安装」 | `WECHAT_BRIDGE_PRESETS`、`resolveWechatBridge` |
| 5 | 微信会话写入的记忆默认是 `wechat-private`：桌面读不到、QQ 也读不到 | `src/shared/types.ts` 的 `CHANNEL_VISIBILITIES` |
| 6 | 已绑定的微信**私聊**按 Owner 记忆放行；微信**群聊**默认拒绝 | `decideOwnerMemoryAccess` |
| 7 | 真实微信 bot 都不提供「按会话的身份服务」，因此默认 fail-closed；要让它们读记忆，需要显式打开 `trustMarkersAsOwner`（见 §4） | `createOwnerGate`、`wechat.trustMarkersAsOwner` |
| 8 | 默认值全部是「不改变既有行为」：两个通道都是 `off` | `DEFAULT_QQ_LINKAGE` |

---

## 1. 通道模型（为什么不是「复制一份 QQ 代码」）

改造前，QQ 的策略是平铺在 `QqLinkageConfig` 上的五个字段。改造后引入「通道策略」：

```ts
interface ChannelPolicy {
  mode: 'off' | 'deny' | 'allowlist'
  markers: SessionMarkers           // origin / agentPreset / cwd
  writeMode: 'inbox-only' | 'direct'
  allowTools: boolean
  trustMarkersAsOwner: boolean      // 仅微信通道使用，默认 false
}

interface QqLinkageConfig {
  // QQ 通道：保留历史平铺字段（既有安装的设置不需要迁移）
  mode, qqMarkers, trustedMarkers, writeMode, allowTools
  // 微信通道：通道中立的策略 + 桥接事实
  wechat: ChannelPolicy & { bridge: WechatBridgeConfig }
}
```

要点：

1. **判定只有一套实现。** `policyForChannel(config, channel)` 把 QQ 的平铺字段映射成
   `ChannelPolicy`，之后所有判定都走同一条代码路径。页面预览与后端拦截因此不可能分叉。
2. **默认零变化。** 微信通道默认 `mode: 'off'`、标记为空、桥接为「自动识别」。
   升级不会改变任何既有用户的记忆注入结果。
3. **`deny-qq` 只属于 QQ。** 微信通道使用通道中立的 `deny`；旧配置里若把 `deny-qq`
   写进 `wechat.mode`，归一化时按 `deny` 处理。
4. **判定优先级**：QQ 标记 → 微信标记 → 受信标记 → 未识别。同时命中时按先命中的通道
   收紧处理，不会出现「既是 QQ 又是微信」的两条互斥结论。
5. **`allowlist` 的作用域**：外部通道按**各自**的 `mode` 判定（QQ 的 `allowlist` 不会
   自动拒绝微信会话，反之亦然）；「未识别来源」的会话没有通道，只要有任一通道处于
   `allowlist`，就按「仅受信」拒绝——否则它会成为绕过路径。

---

## 2. 已适配的真实微信 bot 插件

DSH 没有官方微信插件，但社区有几个形态各异的实现。本插件把它们的接入事实**内置为预设**
（包名、cordis entry、状态路由、状态词表都是读它们源码/路由得出的，不是猜的）：

| 预设 id | 插件 | 状态路由 | 状态词表 | 备注 |
|---|---|---|---|---|
| `dsh-wechat` | `dsh-wechat` | `GET /wechat/api/status` | `logged-in`→已绑定、`scaned`→未绑定、`failed`→失败 | 另有 `/wechat/status`；把微信消息投进已有 DSH 会话 |
| `dsh-channel-wechat-ilink` | `dsh-channel-wechat-ilink` | 无 | — | cordis entry `wechat-channel`；只能靠插件清单判断加载状态 |
| `mindlink-wechat-bot` | `@mindlink-ai/dsh-wechat-bot` | `GET /wechat-bot/state` | `connection.state`：`online`→已绑定、`unpaired`→未绑定、`error`→失败 | 另提供 `wechatBot` 服务（status/send/sendFile） |
| `dsh-channel-wechat` | `dsh-channel-wechat` | 无 | — | cordis entry `channel-wechat` |

识别方式（`qqLinkage.wechat.bridge.preset`）：

- `'auto'`（默认）：按上表顺序，从宿主 `pluginInventory` 里找**第一个已安装**的实现；
- 某个预设 id：强制使用该插件的事实（即使没装，也会如实显示「未加载」）；
- `''`：手动模式，包名 / entry / 路由全部由你填写（支持任何上表之外的桥接）。

**状态词表为什么必须有**：`dsh-wechat` 说的是 `logged-in`，`@mindlink-ai/dsh-wechat-bot`
说的是 `online`，都不是 qqbot 的 `bound`。没有词表就只能显示「无法确认」；有了词表，
「已登录」和「已绑定」在页面上是同一件事，而**不认识的值仍然显示「无法确认」**。

### 2.1 它们都缺的那一块：身份

qqbot 之所以能按会话判断「这是不是主人的私聊」，是因为官方插件注册了 `qqbotContext@v1`。
上面这些微信 bot **都没有**等价服务：

| 插件 | 身份能力 | 本插件的后果 |
|---|---|---|
| `dsh-wechat` | 会话内**内存**记录「最近一条用户消息来自 wechat/gui」，不写会话 header，不注册服务 | 本插件看不到 → 默认拒绝读取记忆 |
| `dsh-channel-wechat-ilink` | 无 | 同上 |
| `@mindlink-ai/dsh-wechat-bot` | `wechatBot` 服务只有 `status/send/sendFile/login/recent`，没有按会话的来源 | 同上 |
| `dsh-channel-wechat` | 无 | 同上 |

因此默认状态下，微信会话能对话、能写（候选进收件箱），但**读不到长期记忆**——这是
fail-closed 的正确结果，而不是 bug。要让它们真正用上记忆，有两条路：

1. **桥接实现身份服务**（推荐，未来）：注册 `wechatbotContext`（形状见 §2.2），
   本插件会自动消费，无需其他配置；
2. **显式信任标记**（现在可用）：打开 `wechat.trustMarkersAsOwner`，声明「命中微信标记的
   会话就是我的」。代价写清楚在页面上：任何能写出同样 `origin/agentPreset/cwd` 的会话
   也会被当成已绑定，因此标记值必须由你控制（例如桥接专用的 `agentPreset` 或 `cwd`）。

### 2.2 桥接可选提供的身份服务 `wechatbotContext`

```ts
ctx.provide('wechatbotContext', {
  getContext(sessionId) {
    return {
      platform: 'wechat',            // 必须显式声明
      conversationType: 'c2c',       // 'c2c' | 'group'
      isPrivate: true,
      ownerId: 'owner-uuid' | null,  // 解绑后必须是 null
      identified: true,
    }
  },
  isKnownSession(sessionId) { ... },  // 可选
  isRegistryHealthy() { ... },        // 可选
  // 可选：配对码流程（与 qqbotContext 同形）
  createPairCode(now?) { ... },
  getStatus() { ... },
  unbind() { ... },
})
```

- 服务名固定为 `wechatbotContext`，与 `qqbotContext` 并列，解绑互不影响。
- 服务缺失时门禁 fail-closed；页面如实显示「服务不可用」。
- `getStatus().qq` 是历史字段名，也接受 `account` 作为通道中立别名。

### 2.3 消息收发在哪里

本插件**不接收也不发送聊天消息**。桥接负责收消息、建/选 DSH 会话、发回复；本插件只在
DSH 的四个执行点上工作（见 §5）。配对码由页面生成，用户在微信私聊里发送
`/pair <code>`，由桥接转交 DSH —— 这一步同样属于桥接的职责。

---

## 3. 配置项

全部保存在本插件既有设置里（`.dsh-memory/config.json`），也可以在
`cordis.patch.yml` 里预设；管理页保存的同名字段优先。

| 键 | 类型 | 默认 | 含义 |
|---|---|---|---|
| `qqLinkage.wechat.mode` | `'off' \| 'deny' \| 'allowlist'` | `'off'` | 微信通道的保护模式 |
| `qqLinkage.wechat.markers` | `{ origins, presets, cwds }` | 全空 | 判定为微信会话的标记 |
| `qqLinkage.wechat.writeMode` | `'inbox-only' \| 'direct'` | `'inbox-only'` | 微信候选记忆的写回方式 |
| `qqLinkage.wechat.allowTools` | `boolean` | `false` | 是否允许微信会话调用记忆工具 |
| `qqLinkage.wechat.trustMarkersAsOwner` | `boolean` | `false` | 把命中微信标记的会话视为已绑定 Owner |
| `qqLinkage.wechat.bridge.preset` | `'auto' \| 预设 id \| ''` | `'auto'` | 桥接识别方式 |
| `qqLinkage.wechat.bridge.packageName` | `string` | `''` | 手动模式：桥接的 npm 包名 |
| `qqLinkage.wechat.bridge.entryId` | `string` | `''` | 手动模式：cordis entry id |
| `qqLinkage.wechat.bridge.statusRoute` | `string` | `''` | 手动模式：只读状态路由（同源绝对路径） |

```yaml
# <profile>/cordis.patch.yml
- id: longterm-memory
  name: dsh-longterm-memory
  config:
    qqLinkage:
      wechat:
        mode: off                  # off | deny | allowlist（策略）
        markers:
          presets: ['wechat-bot']  # 桥接为微信会话设置的 agentPreset
        writeMode: inbox-only
        allowTools: false
        trustMarkersAsOwner: true  # 桥接没有身份服务时的显式信任（见 §2.1）
        bridge:
          preset: auto             # auto | dsh-wechat | mindlink-wechat-bot | ... | ''（手动）
```

约束（`normalizeQqLinkage` / `validateQqLinkagePatch`）：

- `statusRoute` 只接受以单个 `/` 开头的同源路径；`https://…`、`//host/…`、相对路径、
  含查询串或空白的值**一律清空**。探测在浏览器里以同源 `fetch` 执行，允许外部 URL 等于
  让「读状态」变成「向任意主机发请求」。
- `preset` 只接受已知 id 或 `auto`；未知 id 回落到 `auto`（不会把用户笔误当成"手动模式"）。
- 标记去空、去重（大小写不敏感）、每组最多 32 条、每条最多 260 字符。
- 局部更新只改提到的字段：只改 `bridge.preset` 不会抹掉 `mode` / `markers`。

---

## 4. 身份与门禁：三种情况

| 情况 | 是否读得到记忆 | 说明 |
|---|---|---|
| 桥接提供 `wechatbotContext`，私聊、已绑定 | ✅ | 与 QQ 同一套矩阵；群聊仍然拒绝 |
| 桥接不提供身份服务，`trustMarkersAsOwner: false`（默认） | ❌ | fail-closed；对话可用，但读不到长期记忆 |
| 桥接不提供身份服务，`trustMarkersAsOwner: true` | ✅ | 仅当会话命中微信标记，且**没有**相反证据（live 来源 / 已知会话 / 注册表异常） |

`trustMarkersAsOwner` **不放宽通道策略**：`mode: 'deny'` 仍然读不到——它只回答
「这个会话是不是我的」，不回答「这个通道准不准读」。

---

## 5. 四个执行点

| 执行点 | 微信通道的行为 |
|---|---|
| 常驻记忆注入 `standing` | `deny` / `allowlist` 下不注入；`off` 下按身份放行 |
| 每步检索 `recall` | 同上，且被拒绝时连「记忆失效提醒」也不追加 |
| 写回 `write` | `inbox-only` 时强制只进收件箱；候选的可见范围是 `wechat-private` |
| 记忆工具 `tools` | `allowTools: false`（默认）时不可用；文件写入仍是 `wechat-private` |

另外两条与通道无关但影响微信的规则：

1. **聊天来源的 turn 一律进收件箱。** Owner 门禁把微信会话判为 `wechat` 后，追加入参
   `forceInbox`，与 `writeMode` 无关——这是既有跨端设计（QQ 同样适用）。
2. **Owner 门禁。** 微信私聊 + `identified` + 非空 `ownerId` 才放行；群聊、未识别、
   未绑定、服务缺失一律拒绝（除非显式信任标记，见 §4）。放行时返回通道 `wechat`，
   检索层据此只读 `shared` + `wechat-private`。

---

## 6. 可见范围：`wechat-private` 是什么

`MEMORY_VISIBILITIES` 新增一个值，`MEMORY_CHANNELS` 新增一个通道：

| 通道 | 可读的可见范围 |
|---|---|
| `desktop` | `shared`、`desktop-private` |
| `qq` | `shared`、`qq-private` |
| `wechat` | `shared`、`wechat-private` |

- 微信会话写入的记忆默认 `wechat-private`，**桌面与 QQ 都读不到**；只有用户在收件箱
  或共享记忆页显式改成 `shared`，才会被多方读到。
- 旧版本写下的 `qq-private` / `desktop-private` 语义不变。

---

## 7. 三种运行方式（与 QQ 的结论一致）

| 想达到的效果 | 需要做什么 |
|---|---|
| 微信与桌面共享记忆、但微信不读桌面记忆 | 同一 Profile + 两个插件 + 微信 `mode: deny` + 配置标记 |
| 微信与桌面共用 Vault、跑在不同 Profile | 两边各装本插件 + `vaultPath` 指向同一目录 |
| 微信与桌面各用各的记忆 | 不同 `vaultPath`（或只在一侧装插件） |

并发写入仍然依赖既有的 journal / 原子写 / 文件锁；跨进程同时改同一条记忆可能得到
「写入冲突 / 需重载」——这是既有设计，不是微信引入的问题。

> 本插件**不自动修改任何 profile**：不写 `cordis.patch.yml`、不改插件清单、不搬凭据。

---

## 8. 故障排查

| 现象 | 先查什么 |
|---|---|
| 页面显示「未配置」 | 自动识别没认出插件，且没有手填路由。先确认插件装在本 Profile；或选「手动填写」 |
| 页面显示「未加载」 | 路由 404：插件没加载 / 没在本 Profile 启用 / 该版本不注册状态路由 |
| 显示「已安装但读不到状态」 | 清单说装了、路由却 404：停用、加载失败或版本不注册路由 |
| 状态显示「无法确认」 | 插件返回了词表里没有的值。不要猜，按原始 `phase` 去插件文档核对 |
| 微信会话读不到记忆 | 三种可能：① 没配标记；② 桥接没有身份服务且没开 `trustMarkersAsOwner`；③ `mode: deny` |
| 微信会话写不进长期记忆 | 默认行为：聊天来源的候选只进收件箱。到「收件箱」确认后才成为长期记忆 |
| 配对码无法使用 | 配对码由页面生成、在微信私聊发送 `/pair <code>`；桥接必须把私聊消息转交 DSH |

---

## 9. 自动化验证

```bash
npm run build && npm run verify:wechat
```

`scripts/e2e-wechat-channel.mjs` 加载 `lib/host/index.js`，用真实 RPC 路由处理函数、真实
`session/event` 监听器与真实临时 Vault 走一遍：保存微信策略（含手动桥接与预设 id）→
读报告 → 一轮微信对话写回 → 收件箱确认 → 核对 `wechat-private` → 常驻注入拒绝微信会话
→ 工具对已绑定私聊放行、对群聊拒绝 → 打开标记信任后微信会话读得到自己的记忆
（23 项检查）。

测试覆盖：

- `tests/unit/qq-linkage.test.ts`：通道判定、预设归一化、信任开关、四执行点决策；
- `tests/unit/qq-channel.test.ts`：各预设的自动识别、状态词表（`logged-in` / `online`）、
  非法路由不发请求；
- `tests/unit/owner-access.test.ts`：微信矩阵 + 标记信任的放行与拒绝边界；
- `tests/integration/wechat-linkage-service.test.ts`：配置 → RPC → 判定 → 写回 → 可见范围；
- `tests/integration/wechat-channel-e2e.test.ts`：宿主执行点（含「无身份服务 + 信任」）。

---

## 10. 未验证项（不作为断言）

1. **没有在本机装上并登录任何一个真实微信 bot。** 上述预设的包名、路由、状态词表来自
   各包发布产物的源码/路由（`npm pack` 后核对），本插件对它们的探测行为由测试桩覆盖；
   「真机扫码登录后页面显示已绑定」这一条未在本机验证。
2. **真实微信会话的 header 形状**取决于桥接如何创建/选择会话；本插件只认标记。
3. **常驻注入按会话拦截**与 QQ 相同，取决于宿主是否把提示词分区按会话求值；页面以
   `runtime.sessionAwareStanding` 如实显示。
4. **配对码流程**在本仓库只验证了路由转发与状态映射，没有真实桥接可做端到端验证。
