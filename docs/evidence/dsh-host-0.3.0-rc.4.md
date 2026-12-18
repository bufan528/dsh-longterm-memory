# DSH Desktop 0.3.0-rc.4 宿主核验记录（0.5.1 视角）

> 日期：2026-12-18（Asia/Shanghai）。对象：本机 `D:\dsh` 的 DSH Desktop **0.3.0-rc.4**。
> 结论只覆盖本轮实际执行的检查；未做的项明确标注 **未验证**。

## 0. 宿主版本与来源

| 事实 | 证据 |
|---|---|
| 安装包 | `deepseek-harness-0.3.0-rc.4-win-x64.exe`（312,770,288 字节），SHA-512 `v17xQYa8xEJT+McY7D4PJmrMO/Rz+R2h447gAtECY1OVO8AWh10tzFqEKc9I43Xhi7uU5r9MXpazyGZEAhls2A==`，与 `https://download.deepseek.com/dsh-desk/feeds/win-x64/stable.yml` 一致 |
| 桌面壳版本 | `D:\dsh\resources\app.asar` 根 `package.json`：`@deepseek-ai/dsh-desktop` **0.3.0-rc.4**，`dshBuildCommit = 63fc956a03bd0f5959dc06614651ee8016a6b53e`，`dshDesktopUpdateChannel = stable` |
| 宿主运行时 | `app.asar` 内 `dsh/node_modules/@deepseek-ai/`：`dsh`、`dsh-app-boot`、`dsh-tool-bash`、`dsh-settings`、`dsh-client-ui-tool` 均为 **0.3.0-rc.4** |
| exe 版本资源 | `(Get-Item 'D:\dsh\DeepSeek Harness.exe').VersionInfo.FileVersion` = `0.3.0-rc.4` |
| 安装后自检日志 | 启动输出 `Update for version 0.3.0-rc.4 is not available (latest version: 0.3.0-rc.4, downgrade is disallowed)` |

## 1. 0.3.0-rc.3 → 0.3.0-rc.4 的实际差异

来源：`github.com/deepseek-ai/deepseek-harness` compare `dsh-v0.3.0-rc.3...dsh-v0.3.0-rc.4`
（4 个提交：`release(dsh): 0.3.0-rc.4`、`fix(bash): backport optional runtime descriptions to DSH 0.3.0` 与两个合并提交）。

非 `package.json` 变更文件：

- `packages/shell/tool-bash/src/index.ts`：`BashToolArgs.description` 变为可选；`validateCommandArgs`
  改为 `args.description?.trim().length === 0`；`presentBashCall` 在无 `description` 时省略卡片字段；
  `defineTool` 的 `parameters.description.required` 移除，随后在返回时补回
  `parameters.required = ['description', 'command']`（模型 schema 不变，执行/回放接受省略）。
- `packages/client/ui-tool/src/client/tool/models/terminal-card-model.ts`：终端卡片对无 `description`
  的 Bash 调用改用结果里的绝对 `cwd` 判定 one-shot（`shellCall(block, parsed)`）。
- 上述两包的 README / 测试与 `snapshots/session/bash-tool-turn/session.v4.jsonl`。
- 其余全部为版本号字段（`+1/-1`）。

**对本插件的影响**：本插件不消费 `dsh-tool-bash` 的参数校验或 `dsh-client-ui-tool` 的终端卡片模型，
也不读取 `packages/shell/*` / `packages/client/ui-tool/*` 的内部符号。0.3.0-rc.4 未改动 Cordis 上下文、
`webServer.register`、`systemPrompt.section`、`tools.register`、会话事件等本插件使用的宿主接口。

## 2. 宿主兼容性判定（rc.4 实际实现）

对 `app.asar` 内 `@deepseek-ai/dsh-app-boot@0.3.0-rc.4` 的 `lib/index.js` 做了字节级检查：

| 检查 | 结果 |
|---|---|
| `evaluatePluginCompatibility` 存在 | 是 |
| `engines.dsh` 优先判定（`Object.hasOwn(engines, "dsh")`） | 是 |
| `semver.satisfies(..., { includePrerelease: true })` | 是 |
| 回退 `peerDependencies` 里的 `@deepseek-ai/dsh*`（含 `workspace:` 处理） | 是 |
| 读取 `dsh.compatibility` / `dshReleases` | **否**（0 次命中）——与 0.2.1-rc.3 的结论一致：运行时只认 `engines.dsh`（或 peers）与 profile 的 `compatibility.json` 豁免 |

因此 issue #4 的根因只是 `engines.dsh` 范围：`>=0.2.1-rc.3 <0.3.0-0` 不含任何 0.3.0 预发布版本。
0.5.1 改为 `>=0.2.1-rc.3 <0.4.0-0` 后，`0.3.0-rc.1`–`0.3.0-rc.4` 全部满足；
`0.4.0-*` 仍不满足（未验证前不放开）。

## 3. 桌面运行核验（0.3.0-rc.4 宿主 + 已安装的 0.5.0 插件）

> 口径：运行时 profile 里安装的是 0.5.0。0.5.1 相对 0.5.0 只改了路径拼接 helper（由真实文件回归测试覆盖）、
> `engines.dsh` 范围（由 `check-dsh-compat.mjs` 按宿主同规则覆盖）与文档/测试，未改插件加载与 RPC 代码路径。

| 检查项 | 结果 | 证据 |
|---|---|---|
| 桌面宿主启动 | 成功 | 启动 `D:\dsh\DeepSeek Harness.exe` 后进程树正常；stdout 仅 10 行（更新检查 + academic-research-skills 注册日志 + `dsh web: http://127.0.0.1:…`） |
| 兼容性拒绝/警告 | **无** | 启动 stderr 为 0 字节（仅在判定冲突时宿主才输出 `disabling profile plugin …`）；本机 `~/.dsh/profiles/desktop/compatibility.json` 里的 rc.3 豁免不再需要 |
| 长记忆 RPC | **200** | 用启动日志中的 token 换 cookie 后 `POST /dsh-longterm-memory/api/status` → `{"ok":true,"data":{"vault":{...":initialized":true ...}}}`；同 cookie 未认证请求 `/` → 401 |
| 组合配置 | 含本插件行与 preset | 复制 desktop profile 到临时 `DSH_HOME`，用桌面自带 Electron 以 `ELECTRON_RUN_AS_NODE=1` 运行内置 CLI `--profile <temp> --dump-config`，退出码 0；输出含 `dsh-longterm-memory`、`dshmarket`、`dsh-context`、`dsh-whale-widget`、`dsh-purge`、`dsh-academic-research-skills` 与 `preset-ars-team-full` |
| 同行插件 | 正常加载 | `dsh-purge`（`obedience-loaded.json` 更新）、`dsh-context`（缓存写入）、`dsh-academic-research-skills`（注册日志）、`dshmarket`（`/dsh-market/api/v1/capabilities` → 200，1.88.4）、`dsh-whale-widget`（路由响应自定义文案） |
| 0.3.0-rc.4 上的浏览器 E2E | **未验证** | 本轮未重跑 `verify:e2e`；86 项 E2E 的历史记录在 0.2.2-rc.3（`docs/compatibility.md` §12.1） |

> 说明：上表第 4 行的 `--dump-config` 使用 desktop profile 的临时副本（`package.json` + `cordis.patch.yml` + `cordis.yml` + `compatibility.json` + 指向原 profile `node_modules` 的 junction）运行，不修改真实 profile。

## 4. 0.5.1 代码改动摘要（与本记录相关）

- `engines.dsh`: `>=0.2.1-rc.3 <0.4.0-0`（package.json）；README / `docs/README.zh-CN.md` / `docs/compatibility.md` 同步发布该范围。
- `dsh.compatibility.dshReleases`: `0.2.2-rc.3` 改为 `compatible`，新增 `0.3.0-rc.1`–`rc.3` `compatible` 与 `0.3.0-rc.4` `verified-current`。
- POSIX 路径修复（issue #2 / #3）：7 处 `.split('/').join('\\')` 全部替换为 `vaultAbsolutePath()`；lint 增加禁止 `.join('\\')` 的规则；新增 `tests/integration/vault-path-portability.test.ts`。

## 5. 0.5.1 安装版桌面复测（2026-12-19）

`npm publish` 之后，本机 `desktop` profile 从 npm 安装 `dsh-longterm-memory@0.5.1`，
并把 `~/.dsh/profiles/desktop/compatibility.json` 清空为 `{}`（不再有任何版本豁免），随后重启 DSH Desktop 0.3.0-rc.4：

| 检查项 | 结果 | 证据 |
|---|---|---|
| 已安装插件 | `dsh-longterm-memory@0.5.1`（`engines.dsh = >=0.2.1-rc.3 <0.4.0-0`） | `profiles/desktop/node_modules/dsh-longterm-memory/package.json`；profile `package.json` 中为 `"0.5.1"` |
| 兼容性警告/拒绝 | **无** | 启动 stderr 0 字节；无 `disabling profile plugin`；`compatibility.json` 为 `{}` |
| 长记忆 RPC | **200** | 启动日志的 token 换 cookie 后 `POST /dsh-longterm-memory/api/status` → `{"ok":true,"data":{"vault":{...,"initialized":true,...}}}` |
| 更新检查 | 0.3.0-rc.4 为最新 | stdout：`Update for version 0.3.0-rc.4 is not available (latest version: 0.3.0-rc.4, downgrade is disallowed)` |
