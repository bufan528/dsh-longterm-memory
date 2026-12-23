# 0.6.0 发布验收记录

日期：2026-12-23（Asia/Shanghai）。对象：`dsh-longterm-memory@0.6.0`。

## 1. 仓库内验收

| 检查 | 结果 |
|---|---|
| `npm run build` | 通过（host tsc + client bundle `lib/client.js` 890,938 bytes） |
| `npm run typecheck` | 通过 |
| `npm run lint` | 通过（99 个源文件，版本一致性 OK） |
| `npm run check:dsh` | 通过（`>=0.2.1-rc.3 <0.4.0-0`；0.3.0-rc.4 admitted，0.4.x rejected） |
| `npm test` | **91 个测试文件 / 1390 个用例全部通过**（225.42s） |
| `npm run eval:recall:gate` | **通过**：82 题 / 80 条记忆；hybrid Recall@5 0.915、MRR 0.877、Precision@5 0.839；stale/leakage/forbidden/single-char noise 均为 0 |

新增测试：`tests/unit/semantic.test.ts`、`tests/unit/trust-validity.test.ts`、
`tests/unit/git-sync.test.ts`、`tests/integration/mcp-server.test.ts`、
`tests/unit/hot-memory.test.ts`。

## 2. 打包产物

| 资产 | SHA-256 |
|---|---|
| `dsh-longterm-memory-0.6.0.tgz`（133 files，584,713 bytes） | `fe4315140d5dda6d3021b0ec4fa7ce71f18b3201bfd00f9a508eb1e45d2b9584` |
| `dsh-longterm-memory.tgz`（同内容固定别名） | 同上 |

## 2.1 npm 发布

- `npm publish` 成功：`dsh-longterm-memory@0.6.0`，npm registry 时间 `2026-12-23T12:55:46.042Z`，`dist-tags.latest = 0.6.0`。

## 3. 隔离 DSH 宿主烟测

- 临时 `DSH_HOME=.scratch/dsh-home-060`，使用 `D:\dsh\resources\runtime\cli\bin\dsh.cmd plugin --profile lmv add <tgz>` 安装：`dependencies: + dsh-longterm-memory 0.6.0`。
- `dsh --profile lmv --dump-config` 退出码 0，输出包含 `# == dsh-longterm-memory` 行。

## 4. 本轮未验证

- 真实 Ollama / llama.cpp embedding 端点往返；
- 新设置控件（Git 同步、语义召回）与 Recall Lab 语义徽标的真实浏览器 UI 验收；
- DSH Desktop 0.3.0-rc.4 上的 86 项浏览器 E2E 重跑（历史记录在 0.2.2-rc.3）；
- DSH Go 真机、QQ 官方连接器 200 分支、真实模型提取 provider。
