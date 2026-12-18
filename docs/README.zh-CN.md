<p align="center">
  <img src="../icon.svg" width="88" height="88" alt="DSH Memory Vault icon" />
</p>

<h1 align="center">DSH Memory Vault · 长期记忆</h1>

<p align="center"><strong>给 DeepSeek Harness 的长期记忆，存成一份完全属于你自己的 Markdown 仓库。</strong></p>

<p align="center">
  一级侧边栏页面、九个模型工具、按 token 预算召回、可崩溃恢复的历史日志 ——
  无数据库、无遥测、无云端。记忆就是磁盘上 Obsidian 兼容的 <code>.md</code> 文件。
</p>

<p align="center">
  <a href="https://github.com/bufan528/dsh-longterm-memory/stargazers"><img src="https://img.shields.io/github/stars/bufan528/dsh-longterm-memory?style=flat-square" alt="GitHub stars" /></a>
  <img src="https://img.shields.io/badge/license-MIT-22c55e?style=flat-square" alt="MIT License" />
  <img src="https://img.shields.io/badge/DSH-%3E%3D0.2.1--rc.3%20%3C0.4.0--0-7C3AED?style=flat-square" alt="DSH 0.2.1-rc.3 至 0.3.x" />
  <img src="https://img.shields.io/badge/node-%3E%3D20-339933?style=flat-square&logo=node.js&logoColor=white" alt="Node >= 20" />
  <img src="https://img.shields.io/badge/status-preview-E5B650?style=flat-square" alt="Preview" />
  <a href="https://dsh.works/awesome-dsh-plugins/"><img src="https://img.shields.io/badge/listed_on-dsh.works-00c2e9?style=flat-square&labelColor=0d0d0d" alt="listed on dsh.works" /></a>
  <a href="https://dshmarket.com/"><img src="https://img.shields.io/badge/in--app_market-dshmarket-4f6ef7?style=flat-square" alt="available in dshmarket (in-app Plugin Market)" /></a>
</p>

<p align="center">
  <a href="#安装"><strong>安装</strong></a> ·
  <a href="https://awesome-dsh-plugin.com/p/bufan528/dsh-longterm-memory/"><strong>DSH 插件市场</strong></a> ·
  <a href="https://dsh.works/awesome-dsh-plugins/"><strong>dsh.works</strong></a> ·
  <a href="#功能">功能</a> ·
  <a href="#配置">配置</a> ·
  <a href="#数据安全">数据安全</a> ·
  <a href="#隐私">隐私</a> ·
  <a href="#开发">开发</a> ·
  <a href="../README.md"><strong>English</strong></a>
</p>

> **项目状态（2026-12-18）**：`0.5.1` 是维护版本：修复 Linux/macOS 上的 POSIX 数据丢失缺陷
> （vault 相对路径里的 `/` 被转成字面 `\`，`memory_save` 报成功而自己的「旧副本清理」把新文件删掉——
> issue #2、#3）；把 `engines.dsh` 放宽到 `<0.4.0-0`，**DSH 0.3.x 起不再被禁用**（issue #4，
> 已在 0.3.0-rc.4 桌面宿主核验（实测运行的是已安装的 0.5.0，0.5.1 未改加载路径），见 [docs/compatibility.md](compatibility.md) §15）；新增禁止硬编码反斜杠拼接的
> lint 规则与真实文件回归测试。`0.5.0` 让记忆图谱参与召回（强词法种子一跳扩展 + RRF）、
> 新增**召回实验台**与固定中文评测（`npm run eval:recall`）；`0.4.2` 新增**微信机器人通道**与界面打磨；
> `0.4.1` 新增**记忆图谱**工作台与 DSH Go 第 4 个原生面板。最新版本见
> [最新 GitHub Release](https://github.com/bufan528/dsh-longterm-memory/releases/latest)
> （含不带版本号的 `dsh-longterm-memory.tgz`）。
> 并且**已进入两个社区目录**：
> [DSH 插件市场](https://awesome-dsh-plugin.com/p/bufan528/dsh-longterm-memory/)
> （2026-10-19 收录）和
> [dsh.works 社区注册表](https://dsh.works/awesome-dsh-plugins/)
> （`dshworks/awesome-dsh-plugins`，**verified**，2026-10-19 收录）。应用内
> **插件市场 / Plugin Market** 就是 [dshmarket](https://github.com/dsh-market/dsh-market)
> 插件，实时读取同一份目录，因此也可在 dshmarket 中直接发现与一键安装（无需单独提交）。
> 也可执行 `dsh plugin add dsh-longterm-memory@latest`；
> dsh.works 的条目同时供 **dsh-armory** 面板的「插件 → DSH 社区」市场展示与一键安装。
> 桌面应用插件入口已以 **86/86** 真实浏览器检查覆盖八个页签（DSH 0.2.2-rc.3，隔离 profile 与临时 Vault，
> 包含备份预览与恢复）；0.1.5 的「QQ 接入」页另有隔离宿主上的真机验证，
> 见 [docs/evidence/qq-verification.md](evidence/qq-verification.md)。见 [安装](#安装)、
> [0.5.1 更新内容](#051posix-路径修复与-dsh-03x-兼容) 与 [项目状态与限制](#项目状态与限制)。

---

## 0.2.0 更新内容

**破坏性版本**：管理页多出一个一级页签「伙伴中心」（八个面板）。到 0.4.1，导航共有八个顶级页签；RPC 从 50 个增至 59 个，模型工具从 4 个增加到 9 个（新增贴纸/提醒五个动作工具）。贴纸、提醒与人格文档成为 Vault 自有文件
（`Companion/`、`Reminders/`），各自带投递节奏；人格进化先进待审队列、可回滚；Owner 门禁
新增「本机会话」开关，让纯本机安装的桌面会话能读到自己的记忆。存储文件保持兼容，只有对外
接口变大。完整清单与核验中发现并修掉的四个问题见 [CHANGELOG.md](../CHANGELOG.md)。

## 0.1.8 更新内容

**0.1.8** 移除「QQ 接入」页里一个实验性的消息合并控制面。该页恢复为本插件自身负责的内容：
接入状态、记忆联动策略、会话隔离、收件箱、诊断与安全。其余行为不变；已有记忆数据、索引、
工具、提示词注入与其它页签均未改动。

## 0.1.5 更新内容

**0.1.5** 新增第六个页签 **QQ 接入**（导航顺序
`记忆总览 | 记忆检索 | 记忆管理 | 收件箱 | QQ 接入 | 设置`），以及可选的
**QQ ↔ 长期记忆联动策略**（三种模式、四个执行点）与诊断卡片。详见
[docs/qq-integration.md](qq-integration.md)。本轮 86 项真实浏览器 E2E 覆盖八个页签与备份恢复；QQ 页签另在隔离的 `0.2.1-rc.3` 宿主上完成页面验证
（见 [docs/evidence/qq-verification.md](evidence/qq-verification.md)）。

## 0.1.4 更新内容

**0.1.4 是文档发布**：插件已**上架 DSH 插件市场**（2026-10-19 收录），并进入 **dsh.works 社区注册表**（`dshworks/awesome-dsh-plugins`，verified；该注册表同时是 [dsh-armory](https://github.com/2026heshao/dsh-armory) 面板「插件 → DSH 社区」市场的上游数据源）。可在应用内 **插件市场 / Plugin Market** 安装或更新。本版无代码变更，包含 0.1.3 的全部修复。

## 0.1.3 更新内容

- **收件箱可操作了**：内存候选的 **确认入库 / 拒绝** 现在真的生效。确认会写成 active
  记忆（`low` 置信度提升为 `medium`）；重复/补充会合并进已有记忆而不是产生重复；矛盾
  则双方保留。拒绝不写任何文件。
- **自动提取的记忆可以改状态了**：多行 `evidence:` 块标量不再导致 `unsafe-edit` 失败。
- **界面语言设置已生效**（此前会被宿主 locale 覆盖）。
- **设置页不再常驻"有未保存的修改"**。
- **新增真实浏览器端到端套件**（`npm run verify:e2e`），覆盖五个页签，含收件箱、详情、
  设置、批量与合并流程。

完整说明：[CHANGELOG.md](../CHANGELOG.md) ·
[最新 Release](https://github.com/bufan528/dsh-longterm-memory/releases/latest)

![收件箱确认/拒绝已修复](evidence/05-e2e-inbox-confirmed.png)
![合并对话框](evidence/06-e2e-merge-dialog.png)

## 为什么是 DSH Memory Vault？

多数"Agent 记忆"是一个向量库或黑盒服务。本项目做的是相反取舍：

- **Markdown 是唯一事实来源。** 每条记忆是一篇带 YAML frontmatter 的普通笔记，
  可在 Obsidian 或任意编辑器里阅读、编辑、双链、备份；没有私有格式，也不需要导出。
- **索引可以随时丢弃。** `.dsh-memory/index.json` 是派生数据；删掉它，插件会从
  Markdown 完整重建。索引丢失永远不会丢记忆。
- **召回有预算、可核验。** 注入内容在每次组装时按 token/条数上限计算；
  页面能看到模型实际会收到的文本。
- **历史可靠。** 每次变更都有前后摘要、原因和时间戳；写前 outbox 保证崩溃后历史
  可恢复（包括"Markdown 已提交、journal 尚未追加"这一真实窗口）。
- **默认全本地。** 无网络请求、无模型调用、无遥测；唯一流量是管理页与 DSH Host
  之间的本机 RPC。

## 功能

| | |
|---|---|
| **一级侧边栏页面** | 注册 `sidebar.panellist` 一级入口与完整管理页（总览 / 检索 / 管理 / 收件箱 / QQ 接入 / 设置），不是聊天标签页。 |
| **九个模型工具** | 记忆：`memory_search`、`memory_get`、`memory_save`、`memory_forget`（保存前拒绝凭据类内容）。动作（0.2.0）：`sticker_pick`、`sticker_ingest`、`reminder_create`、`reminder_list`、`reminder_complete`。 |
| **自动提取** | 在真实 `turn/end` 边界做**本地规则**候选提取；可选的模型辅助提取**默认关闭**。 |
| **排序召回** | 基于 Markdown 的 BM25 风格词法排序，支持类别 / 状态 / 标签过滤与 token 预算。 |
| **记忆生命周期** | `pending → active → stale / superseded / archived / conflict`，置信度 `low/medium/high`；低置信度与敏感内容进入收件箱等待人工确认。 |
| **安全更新** | 确定性去重/合并：重复→合并；补充→更新并保留来源；矛盾→双方保留；低置信度→收件箱。 |
| **冲突处理** | 矛盾事实并排保留、绝不静默覆盖；冲突页支持 keep / merge / both。 |
| **崩溃安全写入** | 单文件原子替换、文件锁、乐观 checksum 并发控制、持久化 journal outbox 与幂等恢复。 |
| **Obsidian 兼容** | 仓库带 `.obsidian/`、`[[wikilinks]]`、稳定 frontmatter 与人类可读的 `Index/`。 |
| **中英双语界面** | `language: zh | en`。 |
| **可选的 QQ 接入页签** | 展示官方 `@tencent-connect/dsh-qqbot` 的接入状态、联动策略与诊断；不重新实现 QQ 协议、不复制官方连接代码、不接触凭据。 |
| **零 `@deepseek-ai/*` 运行时依赖** | Host 只使用传入的 Cordis context，DSH 内部升级不会破坏 bundle。 |

### 界面

真实验收截图（headless Chrome + 真实 Host 数据，无 mock）：

| 侧边栏入口 | 管理页面 |
|---|---|
| ![侧边栏入口](evidence/02-sidebar.png) | ![管理页面](evidence/03-page.png) |

更多：[总览](evidence/04-1-overview.png) · [检索](evidence/04-2-search.png) · [管理](evidence/04-3-manage.png) · [收件箱](evidence/04-4-inbox.png) · [设置](evidence/04-5-settings.png) · [深色主题](evidence/theme-dark.png)

## 工作原理

```mermaid
flowchart LR
  A[DSH host] -->|工具 / 系统提示段| P[Memory Vault Host 插件]
  U[侧边栏页面] -->|本机 HTTP RPC| P
  P --> V[(Markdown 仓库<br/>唯一事实来源)]
  P --> I[(index.json<br/>派生数据)]
  P --> J[(journal outbox<br/>历史)]
  P --> Q[(quarantine<br/>损坏笔记隔离)]
  V -. 重建 .-> I
  J -. 恢复 .-> V
```

- **Host** 负责仓库、索引、journal 与提取；除非你显式开启模型辅助提取并配置自己的
  Provider，否则不会调用模型。
- **管理页**通过仅回环的 RPC 面读写（`POST /dsh-longterm-memory/api/<method>`，
  29 个方法），带浏览器信任栅栏（回环 / trusted hosts、`Origin`、`sec-fetch-site`）。
- **召回**：`memory_search` 与自动注入共用同一引擎；显式召回可包含退役记忆（标注为
  历史），注入只用当前事实。`POST /api/previewStanding` 与 `POST /api/previewRecall`
  返回将注入的确切文本。

## 安装

### 方式 A —— 从应用内市场安装（dshmarket，桌面端推荐）

> **市场更新的真实机制**：目录条目带有 `npm` 字段，所以 dshmarket 以 **npm `latest`**
> 为准，而不是条目里同时列出的 GitHub Release tarball 地址。目录自身还保存一个版本号，
> 每天 02:23 UTC 重建一次；因此新版本发布后，卡片可能要等下一次构建才显示「有更新」。
> 若卡片仍显示旧版本，请改用下面的**方式 C** 立即安装 0.5.1。

在桌面应用内打开 **插件市场 / Plugin Market**，搜索 **长期记忆** 或 **DSH Memory
Vault**，在插件卡片上安装/更新，按提示重启应用。应用内市场就是
[dshmarket](https://github.com/dsh-market/dsh-market) 插件
（[dshmarket.com](https://dshmarket.com/)），它实时读取同一份
[awesome-dsh-plugin](https://awesome-dsh-plugin.com/p/bufan528/dsh-longterm-memory/)
目录（2026-10-19 收录），因此**无需单独向 dshmarket 提交或关联**。首次收录后，
每次 `npm publish` 发布的新版本会在目录下次重建后出现在市场中并可一键更新。

市场页面：<https://awesome-dsh-plugin.com/p/bufan528/dsh-longterm-memory/>

> **也可通过 dsh-armory 发现。** [dsh-armory](https://github.com/2026heshao/dsh-armory)
> 面板的 **插件 → DSH 社区** 市场读取
> [dshworks/awesome-dsh-plugins](https://github.com/dshworks/awesome-dsh-plugins) 注册表
> （可浏览 [dsh.works](https://dsh.works/awesome-dsh-plugins/)），本插件在其中为
> **verified**、npm 名为 `dsh-longterm-memory`。**无需单独向 dsh-armory 提交**：保持
> npm `latest` 为最新，即可让两个目录同步。

### 方式 B —— 从 npm 安装最新版

```bash
dsh plugin --profile web add dsh-longterm-memory@latest
```

> 最新 **npm** 版本：`dsh-longterm-memory@0.5.1`。使用 `@latest`（或省略版本号）可确保
> 每次都安装最新**已发布**版。最新 **GitHub** 版本为 `v0.5.1`；两者是同一份构建。

### 方式 C —— 下载最新打包 tarball（无需构建）

每个 GitHub Release 都同时附带**不带版本号的最新别名**（`dsh-longterm-memory.tgz`）、
带版本号的副本，以及各自的 SHA-256 校验文件，因此「下载最新」不需要知道版本号：

```powershell
# 固定 URL —— 永远指向最新 Release
Invoke-WebRequest -Uri https://github.com/bufan528/dsh-longterm-memory/releases/latest/download/dsh-longterm-memory.tgz -OutFile .\dsh-longterm-memory.tgz

# 可选：用发布出来的 .sha256 资产校验
Invoke-WebRequest -Uri https://github.com/bufan528/dsh-longterm-memory/releases/latest/download/dsh-longterm-memory.tgz.sha256 -OutFile .\dsh-longterm-memory.tgz.sha256
(Get-FileHash .\dsh-longterm-memory.tgz -Algorithm SHA256).Hash.ToLower() -eq ((Get-Content .\dsh-longterm-memory.tgz.sha256) -split '\s+')[0]

dsh plugin --profile web add .\dsh-longterm-memory.tgz
```

装好 `gh` CLI 时同样可以按固定名字下载（不带版本号）：

```powershell
gh release download --repo bufan528/dsh-longterm-memory --pattern "dsh-longterm-memory.tgz" --dir .
dsh plugin --profile web add .\dsh-longterm-memory.tgz
```

没有 `gh`？打开
<https://github.com/bufan528/dsh-longterm-memory/releases/latest> 手动下载即可。

### 方式 D —— 从本仓库构建并安装 tarball（已验证）

需要 Node.js ≥ 20 与 DSH CLI。**请使用隔离的 `DSH_HOME`**，避免测试 profile 触碰
日常 profile：

```bash
npm install
npm run build
npm pack                     # 产出 dsh-longterm-memory-0.5.1.tgz

$env:DSH_HOME = "<临时目录>"              # PowerShell
# export DSH_HOME="<临时目录>"            # bash
dsh plugin --profile lmv add .\dsh-longterm-memory-0.5.1.tgz

dsh --profile lmv --no-open --port 0
```

打开 Web UI，点击侧边栏 **长期记忆 / Long-term Memory**，选择仓库目录（或让插件
初始化）。也可以预先配置：

```yaml
# <DSH_HOME>/profiles/lmv/cordis.patch.yml
- id: longterm-memory
  name: dsh-longterm-memory
  config:
    vaultPath: 'D:/path/to/DSH Memory'
    language: zh
```

> **数据位置警告**：若未设置 `vaultPath`，插件会初始化默认位置
> （Windows 为 `~/Documents/DSH Memory`）。`DSH_HOME` 只隔离 profile，**不隔离
> 仓库**。测试时务必显式设置 `vaultPath`。

## 快速开始

1. 按上述方式安装并打开页面。
2. 点击 **初始化 / Initialize**，选择目录（已有 Obsidian vault 也可直接使用）。
3. 点击 **新建 / New** 创建记忆，或让自动提取在回合结束时收集候选；低置信度条目会
   出现在 **收件箱 / Inbox**。
4. 向模型提出相关问题：插件会注入常驻记忆段，工具会返回排序后的命中。
5. 在 **设置 / Settings** 调整预算、逐步召回、提取与语言。

## 仓库结构

```
DSH Memory/
├── README.md                  # 生成文件；用户修改会被保留
├── Memory Home.md             # 入口页
├── .obsidian/                 # 让 Obsidian 识别为 vault
├── Profile/  Preferences/     # 用户背景 / 长期偏好
├── Projects/  Projects/State/ # 项目 / 项目进展
├── Decisions/  Knowledge/     # 决策 / 知识
├── Experiences/  Tasks/       # 经验教训 / 任务
├── Inbox/                     # 待确认候选
├── Archive/  Conflicts/       # 已退役 / 冲突记忆
├── Index/                     # 人类可读索引（重建时覆盖）
├── History/                   # 变更历史说明
└── .dsh-memory/               # config.json, index.json, journal/, quarantine/
```

记忆类别：`profile`、`preference`、`project`、`project-state`、`decision`、
`knowledge`、`experience`、`task`。
项目、项目进展、决策和任务记忆可带可选的 `project` 作用域（从会话工作目录推导）。
在某个项目中召回时，只包含本项目与全局记忆，不会读取其他项目的状态。状态：`active`、`pending`、`stale`、
`superseded`、`conflict`、`archived`。格式详见
[docs/storage-format.md](storage-format.md)。

## 配置

全部可选；默认值在 `src/host/config.ts`，可在 profile 的 `cordis.patch.yml` 覆盖。

| 键 | 默认 | 含义 |
|---|---|---|
| `vaultPath` | 自动发现 / 初始化 | 记忆仓库绝对路径 |
| `language` | `zh` | 界面语言（`zh` / `en`） |
| `enableTools` | `true` | 暴露全部模型工具（9 个） |
| `enablePromptSection` | `true` | 注入常驻记忆段 |
| `standingBudgetTokens` | `700` | 常驻段 token 上限 |
| `standingMaxItems` | `12` | 常驻段条数上限 |
| `recallBudgetTokens` | `600` | 单次召回 token 上限 |
| `recallMaxItems` | `8` | 单次召回条数上限 |
| `enablePerStepRecall` | `false` | 逐步注入检索记忆（该消息会在本会话内反复回放） |
| `enableAutoExtraction` | `true` | 回合结束时本地规则提取 |
| `enableLlmExtraction` | `false` | 可选的模型辅助提取（把回合文本发给**你的** Provider） |
| `redactSecrets` | `true` | 拒绝凭据类候选 |
| `sensitiveNeedsConfirmation` | `true` | 健康/财务/身份内容等待确认 |
| `maxCandidatesPerTurn` | `5` | 每回合提取上限 |

## 0.5.1：POSIX 路径修复与 DSH 0.3.x 兼容

两处外部反馈修复：

- **Linux/macOS 数据丢失（issue #2、#3）**：vault 相对路径在 7 处被 `split('/').join('\\')` 变成字面反斜杠，
  POSIX 上会写出一个名字含 `\` 的单文件，随后被 `findPreviousPath()` 判定为「旧副本」删除——
  `memory_save` 返回成功但磁盘上没有文件。现在统一走 `vaultAbsolutePath()`（由宿主平台决定分隔符），
  `scripts/lint.mjs` 禁止源码中的 `.join('\\')`，并新增真实文件回归测试 `tests/integration/vault-path-portability.test.ts`。
- **DSH 0.3.x 兼容（issue #4）**：`engines.dsh` 从旧上界 `<0.3.0-0` 放宽为 `>=0.2.1-rc.3 <0.4.0-0`，
  0.3.0-rc.1 起不再被宿主禁用；已在 0.3.0-rc.4 桌面宿主核验（已安装的 0.5.0：加载无警告、RPC 200、`--dump-config` 含本插件行；0.5.1 未改加载与 RPC 代码），
  详见 [docs/compatibility.md](compatibility.md) §15 与 [docs/evidence/dsh-host-0.3.0-rc.4.md](evidence/dsh-host-0.3.0-rc.4.md)。
- **门禁**：`npm run check:dsh` 校验 `engines.dsh` 的版本矩阵（`--latest` 额外探测 npm 最新 DSH，范围不覆盖时失败）。

## 0.5.0：图谱参与召回（Memory Intelligence）

检索不再只有词法一路。从最多 3 个强相关种子出发，沿**用户手写的 `[[双链]]`** 与**记录了理由的
自动关联**做**一跳**扩展，再用 RRF 按排名融合两个通道——不相加不同量纲的分数。权限不变：每条边
的两端都单独校验可见范围，关系永远不会把记忆带进调用方读不到的范围。

每次召回都会写一条**召回 Trace**（通道统计、种子、每条记忆由哪条关系带进来、真正进入上下文的
ID），只存在 Host 进程内存里，重启清空，**不保存问题原文**。检索页新增**召回实验台**，可以并排
对比 legacy 与 hybrid 并查看解释；`memory_search` 工具使用同一套引擎，因此默认安装就能受益，
无需开启逐步注入。

固定评测（59 条记忆 / 60 条中文问题）：Recall@5 0.883 → 0.917，多记忆关联类 0.750 → 0.917，
MRR、精确率、噪声与范围泄露均无退化。跑 `npm run eval:recall` 可复现。顺手修掉两个问题：自动注入
此前并未真正启用相关性门槛；模板小标题与占位证据被当作正文切词（「来源」曾命中所有记忆），索引
升级到 v10，首次启动会重建一次。详见 [docs/recall-lab.md](recall-lab.md)。

## 聊天接入：QQ + 微信（可选，0.1.5 起；0.4.2 起含微信）

第五个页签是 **聊天接入**（0.4.2 起由「QQ 接入」更名，因为它同时承载两个通道），完整导航
顺序为 `记忆总览 | 记忆检索 | 记忆管理 | 收件箱 | 聊天接入 | 伙伴中心 | 设置`。它只做
**状态展示、导航指引、联动策略与诊断**，不重新实现任何聊天协议，也不复制通道插件的连接
代码。页面顶部可在「QQ 通道 / 微信通道」之间切换；记忆联动卡片同时展示两个通道各自的
策略。

### 微信机器人（0.4.2 起）

微信**没有**官方 DSH 插件，本插件也不假装有：桥接的包名、entry id 与只读状态路由由你
填写，未填写时页面显示「未配置」而不是「未安装」。微信通道与 QQ 共用同一套判定函数，
但有**各自一份**策略（`qqLinkage.wechat.mode` / `markers` / `writeMode` / `allowTools`）、
**各自一个**身份服务（`wechatbotContext`，与 `qqbotContext` 同形）和**各自一个**可见范围
（`wechat-private`：桌面与 QQ 都读不到）。微信私聊绑定后放行，群聊默认拒绝。详见
[docs/wechat-integration.md](wechat-integration.md)。

### 页面做什么

- 用同源 `GET /qqbot/im-qqbot/bind` 探测官方插件（4 秒超时）：`200` = 已加载
  （`phase` 为 `bound` / `waiting` / `starting` / `saving` / `failed`），`404` = 未安装 /
  未加载，其它 = **无法确认**。**不用** `ctx.get('im-qqbot')`——官方插件不注册任何
  cordis 服务，加载了也只会拿到 `undefined`。
- **不会替你打开官方绑定页**：宿主有通用的 main 页导航 API，但官方绑定 UI 在设置分区 /
  右侧栏 Tab，第三方没有可靠的公开打开路径；因此只给准确指引：应用内
  「设置 → QQ 机器人」或右侧栏「QQ 机器人绑定」。
- **不生成二维码、不显示 AppSecret**（只显示官方状态路由自己回传的非机密 `appId`）。

### 记忆联动

默认关闭的四个执行点策略：

| 模式 | 效果 |
|---|---|
| `off`（默认） | 与未接入 QQ 时完全相同 |
| `deny-qq` | 命中你配置的 QQ 标记的会话不读取长期记忆 |
| `allowlist` | 只有命中受信标记的会话才读取长期记忆 |

四个执行点是：常驻提示词段、每步检索、回合结束写回（QQ 候选默认只进收件箱，除非
`writeMode: direct`）与四个记忆工具（`allowTools` 默认 `false`）。QQ 会话只能靠**你
声明**的 `origin` / `agentPreset` / `cwd` 标记识别（例如官方插件配置里的 `preset` /
`cwd`）。**私聊与群聊无法区分**：官方插件内部知道 scope，但不写进 DSH 会话 header，
因此本插件不做假的群聊隔离。详见 [docs/qq-integration.md](qq-integration.md) §5。

### 凭据与 Profile 模式

- 官方插件把 `appId` / `appSecret` 以**明文** YAML 写入
  `<profile>/cordis.patch.yml`（无密钥库、无加密）。本插件不读取那份配置、不保存任何
  凭据，`appSecret` 永不显示（页面只在已绑定时展示官方状态路由自己回传的非机密
  `appId`），也不代理该文件。
- **同 Profile**：QQ 会话与桌面会话共享同一 Vault（同一份记忆）——这正是需要
  `deny-qq` / `allowlist` 的原因。
- **独立 Profile**：在 QQ 的 profile 里也要安装本插件，并把两边 `vaultPath` 指向同一个
  Vault；并发写入依赖既有的 journal / 原子写 / 文件锁机制。**本插件不自动修改任何
  profile。**
- **配置不一致**：`vaultPath` 不同就是两个互不共享的 Vault（不是 bug）。详见
  [docs/qq-integration.md](qq-integration.md) §7。

### 兼容性提醒

官方 `@tencent-connect/dsh-qqbot` 只验证过 DSH `0.1.0-rc.8` 与 `0.2.0-rc.2`，
**没有**验证 `0.2.1-rc.3`；宿主因 peer 范围会放行，但**能装 ≠ 官方验证**（0.2.1 线有
open 的社区回归报告 issue #60 / #58）。见 [docs/compatibility.md](compatibility.md) §13。

### 安装官方插件（可选）

```bash
npx @deepseek-ai/dsh plugin --profile <profile> add @tencent-connect/dsh-qqbot
```

然后在应用内「设置 → QQ 机器人」或右侧栏「QQ 机器人绑定」完成绑定（0.5.1+ 才有端内
UI，旧版只有终端二维码）。官方插件是独立项目，本插件只读取它的绑定状态。

## 数据安全

- **单文件原子写**（临时文件 + rename）与**按文件加锁**（含陈旧锁检测，失败时释放、
  绝不泄漏）。
- **乐观并发**：编辑携带期望 checksum；过期编辑被拒绝并提示重新载入，不会覆盖他人修改。
- **索引可重建**：`rebuildIndex` / `syncIndex` 可从删除或损坏的索引恢复；损坏诊断
  会显式暴露而非隐藏。
- **可靠 journal**：每次变更写入前后摘要、原因、时间戳；月度归档失败时由写前 outbox
  恢复，重复归档幂等，且同 `eventId` 不同内容会显式报完整性错误，绝不静默合并。
- **崩溃窗口测试**：用真实子进程 SIGKILL 验证提交边界，而非模拟异常——包括
  "Markdown 已写、提交标记未落盘"与"恢复过程本身再次中断"。
- **隔离区**：无法安全解析的笔记被隔离，绝不删除。

## 隐私

- **默认无遥测、无外联。** Host 侧验收运行观察到 0 次网络调用；客户端请求目标只有
  DSH 本机 RPC 与（打开 QQ 页时）同源只读探测 `GET /qqbot/im-qqbot/bind`，都是本机
  回环。0.1.3 的桌面端 E2E 运行了真实页面并断言无页面错误 / 无未捕获异常；它不是
  包级别的网络抓包审计。
- **模型使用可选**：自动提取是本地规则；模型辅助提取默认关闭，开启后使用你在 DSH
  中配置的 Provider。
- **凭据被拒绝**：密码 / API Key / 令牌 / 私钥类内容在进入仓库前被拦截；敏感类别需
  显式确认。
- **注入内容视为数据而非指令**：记忆会被包装并标注为不可信数据。详见
  [docs/privacy.md](privacy.md)。

## 兼容性

| | |
|---|---|
| DSH 运行时 | `>=0.2.1-rc.3 <0.4.0-0`（`engines.dsh`；**不支持** `0.2.0-rc.2`；0.3.x 自 0.5.1 起支持） |
| 已验证 DSH 版本 | `0.3.0-rc.4` —— 宿主级核验：已安装的 0.5.0 插件加载无兼容性警告、`POST /dsh-longterm-memory/api/status` → 200（0.5.1 未改加载路径，见 [docs/compatibility.md](compatibility.md) §15）；86 项浏览器 E2E 运行在 `0.2.2-rc.3`（§12） |
| Node.js | `>=20` |
| 平台 | Windows / macOS / Linux（Node 路径规则；0.5.1 起 POSIX 路径有回归测试与 CI 覆盖） |
| npm 包名 | `dsh-longterm-memory` —— **npm 与 GitHub 均已发布 0.5.1** |
| 下载方式 | [最新 GitHub Release](https://github.com/bufan528/dsh-longterm-memory/releases/latest) 的固定别名 `dsh-longterm-memory.tgz`（含 `.sha256`），或 npm `@latest`（0.5.1） |
| DSH 插件市场 | **已上架** [awesome-dsh-plugin](https://awesome-dsh-plugin.com/p/bufan528/dsh-longterm-memory/)（2026-10-19 收录）；更新跟随 npm `latest` |
| dshmarket（应用内市场） | **已收录**，通过与上面相同的 [awesome-dsh-plugin](https://awesome-dsh-plugin.com/p/bufan528/dsh-longterm-memory/) 目录；目录每天按 npm `latest` 重建（无需单独向 dshmarket 提交） |
| dsh.works 注册表 | **已收录 + verified**（[dshworks/awesome-dsh-plugins](https://dsh.works/awesome-dsh-plugins/)，2026-10-19）；供 **dsh-armory** 面板的「插件 → DSH 社区」市场展示与一键安装 |

`dsh.compatibility` 仅为说明性元数据；`engines.dsh` 是唯一决策来源。细节与证据见
[docs/compatibility.md](compatibility.md)。

**DSH Go 手机端**（Android / iOS）：已适配原生桥接——4 个原生面板（含记忆图谱摘要）、状态条、胶囊、
9 种原生工具卡，以及针对手机触控优化的管理页。安装方式、能力矩阵与诚实的验证边界见
[dsh-go.md](dsh-go.md)（`0.2.2-rc.1` 为静态兼容声明，未在真机验证）。

## 开发

```bash
npm install
npm run build        # tsc -> lib/host，esbuild -> lib/client.js
npm run typecheck    # tsc --noEmit
npm run lint         # 契约检查 + 版本一致性检查
npm test             # 核心套件（77 个文件 / 1191 个用例，2026-11-24 实测）
npm run test:external  # 可选：跨仓 QQ/profile 验收
npm run check        # build -> typecheck -> lint -> test（干净检出安全）
npm run pack:plugin  # build + npm pack
npm run verify:e2e -- --url "http://127.0.0.1:<port>/?token=..."   # 真实浏览器 E2E（86 项）
```

`verify:e2e` 通过 CDP 驱动真实 Chrome，点击真实管理页，并用插件 RPC 与磁盘上的
Markdown 文件校验每个效果。对需要 token 的桌面端监听端口，可先为本机生成桌面临时会话
cookie，再用 `--cookie-file <name=value 文件>` 传入。

测试覆盖单元、集成、打包、真实 HTTP 路由校验与确定性故障注入（含真实子进程强杀）。
浏览器验收脚本是零依赖 CDP 客户端，使用 Node 内置 `WebSocket`。

## 项目状态与限制

- **预览版**：API 与存储格式仍可能变化；`0.1.0` 是首个公开版本，当前发布版为 `0.5.1`。
- **npm 已发布**：`dsh-longterm-memory@0.5.1`（2026-12-18）；npm `latest` 指向该版本，
  注册表安装已验证。同一份构建附带在最新 GitHub Release
  （`dsh-longterm-memory-0.5.1.tgz` 与固定别名 `dsh-longterm-memory.tgz`，均含 `.sha256`）。
- **已上架 DSH 插件市场**：条目位于
  [awesome-dsh-plugin](https://awesome-dsh-plugin.com/p/bufan528/dsh-longterm-memory/)
  目录（2026-10-19 收录）。可在应用内 **插件市场 / Plugin Market** 安装；后续版本通过
  npm `latest` 自动被发现，无需逐版本重新提交。中国区目录镜像可能比源站滞后约一天。
- **dshmarket（应用内市场）已收录**：应用内 **插件市场 / Plugin Market** 就是
  [dshmarket](https://github.com/dsh-market/dsh-market) 插件，每次打开都会实时读取同一份
  awesome-dsh-plugin 目录，因此本插件已经可以在其中发现与一键安装——不存在单独的
  dshmarket 提交、认领或关联步骤。2026-10-21 线上注册表显示版本 `0.1.4`、5 张截图；
  更新跟随 npm `latest`。
- **dsh.works 已收录**：条目位于
  [dshworks/awesome-dsh-plugins](https://github.com/dshworks/awesome-dsh-plugins)，状态为
  `verified`、npm 名为 `dsh-longterm-memory`（2026-10-19 收录），因此
  [dsh-armory](https://github.com/2026heshao/dsh-armory) 面板的「插件 → DSH 社区」市场
  可直接展示与安装，无需单独向 dsh-armory 提交。两个目录都跟随 npm `latest`；
  dsh-armory 每隔几分钟重验缓存，新安装会直接拉取最新目录。
- **桌面端验证记录**：本轮在 DSH **0.2.2-rc.3** 的隔离 profile 与临时 Vault 上通过 **86/86 项**真实浏览器 E2E，
  覆盖八个页签、文件选择备份预览、恢复进收件箱、收件箱跳转及 0.4.2 的首次使用与设置预设。
- **QQ 接入（0.1.5）**：QQ 页签、联动策略与诊断已写入
  [docs/qq-integration.md](qq-integration.md)，并在隔离的 DSH `0.2.1-rc.3` 宿主上用真实
  浏览器完成验证（见 [docs/evidence/qq-verification.md](evidence/qq-verification.md)）；
  但**尚未**并入 86 项 E2E 套件。本机未安装官方 QQ 插件，探测只实测到 `404` 分支，
  官方插件的 200 分支与真实机器人行为仍未验证。
- **Markdown / AGENTS.md 导入**：支持 `.md` 文件与工作说明文件；先预览，确认后只进入
  Inbox，绝不直接成为可用记忆。AGENTS.md 会标为项目知识/决策候选并保留来源。
- **召回审计**：概览页显示最近自动注入的记忆 ID、原因、token 与项目作用域；只写元数据，
  不保存对话原文。
- **已知后续项**：收件箱候选持久化在 `.dsh-memory/candidates.json`，重启后仍保留；
  确认前不计为记忆文件、也不放入 `Inbox/`，确认或拒绝后离开队列。仍有少量并发与移动原子性边界；审查中发现的 frontmatter
  与锁问题已在 `0.1.0` 修复并由测试锁定。
- **仓库位置**：未设置 `vaultPath` 时插件会初始化 `~/Documents/DSH Memory`；
  测试时请显式设置以隔离数据。

## 文档

| 文档 | 内容 |
|---|---|
| [docs/architecture.md](architecture.md) | 架构、DSH 接口使用、提示词组装 |
| [docs/storage-format.md](storage-format.md) | Markdown / frontmatter / 索引 / 日志格式 |
| [docs/privacy.md](privacy.md) | 隐私与威胁模型 |
| [docs/compatibility.md](compatibility.md) | 兼容性契约与证据 |
| [docs/qq-integration.md](qq-integration.md) | QQ 接入页签、官方插件探测、记忆联动、Vault 与 Profile 模式 |
| [docs/verification.md](verification.md) | 验证记录与验收证据 |
| [CHANGELOG.md](../CHANGELOG.md) | 每个发布版本的更新记录 |
| [docs/troubleshooting.md](troubleshooting.md) | 恢复步骤与常见问题 |
| [docs/evidence/](evidence/) | 截图与原始验收数据 |

## 许可证

[MIT](../LICENSE)





