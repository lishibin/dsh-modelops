# 验证与社区贡献

## 兼容范围

| 组件 | 受测范围 |
| --- | --- |
| 运行时 | Node.js 22.19.0 和 24.22.3 的单元测试，Darwin x64。宿主验证使用 Node.js 24.22.3 |
| DSH | `0.2.2-rc.5`、`0.3.0-rc.2`、`0.3.0-rc.3`、`0.3.0-rc.4`，Web、headless、独立 modelops 配置、Cordis bundle |
| 上游评测 | `dsh-eval@0.5.40` 的 EvalRun 格式。兼容性试验使用独立依赖树和本地测试适配器 |
| 执行范围 | 离线 CLI、显式绑定的新会话、独立 modelops 配置中由使用者确认的单任务 Auto。默认 headless bundle 仍只被动采集 |

0.3.1 的插件安装范围为 `>=0.2.2-rc.5 <0.4.0-0`。市场测试调用 DSH 自身的兼容性检查器，核对以上四个版本均可安装，并验证 `0.2.2-rc.4`、`0.4.0-alpha.1` 和 `0.4.0` 仍被拒绝。范围内其他版本尚未逐一测试。

实验设计的 `dshVersion` 只能填表中四个版本之一。示例默认使用 `0.2.2-rc.5`。在新目录登记实验前，按 `dsh --version` 填写实际版本。Auto 会核对宿主组件和策略的版本，切换宿主后需重新评测、审批。独立 CLI 需要 Node.js 22.19+，宿主另有 Node.js 版本要求。

## 在源码目录验证

```sh
npm ci --ignore-scripts
npm run check
npm test
npm run smoke:host
npm run smoke:plans
npm run smoke:auto
npm run smoke:transport
npm run smoke:bundle
npm run smoke:pack
npm ci --prefix scripts/compat --ignore-scripts
npm run smoke:compat
npm run smoke:paired
```

前 3 条可以在没有 DSH 的环境运行。宿主测试默认验证 `0.2.2-rc.5`。将 `dsh` 放在 PATH 上，或用 `DSH_BIN` 指向它的 Node 启动文件。验证其他版本时应同时指定版本和启动文件，例如 `DSH_TEST_VERSION=0.3.0-rc.4 DSH_BIN="$(command -v dsh)" npm run smoke:host`。bundle 测试还需要 DSH 使用的包管理器。首次安装兼容依赖时需要 npm 仓库连接或缓存，运行时不依赖这些包。测试只启动本地模拟适配器。宿主脚本创建临时 HOME、DSH_HOME 和独立工作区，仅传入运行必需的环境变量。

| 命令 | 验收范围 |
| --- | --- |
| `npm test` | 实验分组与清单、费用与重试、绑定与弃权、文本脱敏、并发导入、统计判定、模板、版本复核、报告重建 |
| `smoke:host` | 加载真实 DSH headless 组件。测试专用驱动替换默认一次性 runner，创建独占新会话，在 followup 前绑定 runId。核对请求头和记录适配器看到的实际 provider、model、reasoningEffort |
| `smoke:plans` | 在真实 DSH 中用本地适配器验证四组执行方案。核对根会话、两名执行者和晚到回传，共 13 次模拟调用。只跑一组需求，不能给出节省结论 |
| `smoke:auto` | 在独立配置核对宿主版本不符时零请求，再跑两档模型、影子对比、撤销授权、重复提交和一次真实工具标记写入。第二个工具任务写入后触发急停，检查后续模型请求数为零 |
| `smoke:transport` | 在独立 DSH 进程加载内置 DeepSeek 适配器。用进程内模拟的 fetch 核对序列化模型、effort、输入输出与缓存计价、独立验收和端点变更拒绝。测试使用保留的 .invalid 地址和无效示例凭据 |
| `smoke:bundle` | 在临时 headless 配置安装本地 bundle，执行宿主验证，移除插件并核对配置 |
| `smoke:pack` | 在临时目录安装 npm 压缩包，通过独立 DSH 指令与本地 CLI 复算同一报告 |
| `smoke:compat` | 经原始评测库启动一次真实 headless 任务，核对导出、会话用量与费用。正则成功缺少独立代码证据时，保持不可判定 |
| `smoke:paired` | 预登记两条路线和三类任务，六次真实宿主调用。独立检查已知代码变体，核对报告中的所有费用。每类仅一个需求组，结论必须为证据不足 |

P0 包含并发的两次不同路由、一次手动选择和一次取消。取消后加载持久化会话，插件拒绝把旧会话绑定为新任务。专用驱动以独占创建的本地标记阻止同一任务在本次试验中重复提交。该验证不承诺第三方部署的端到端恰好一次交付，也未验证真实供应商的后端归属。

测试中的仓库证据、验收标签与费用均为隔离夹具，不能作为线上启用依据。`scripts` 不随 npm 运行包分发。升级和卸载步骤见 [Auto 指南](auto.md)。

## 上游兼容性

[DSH 的 Agent 接口](https://deepseek-harness.github.io/deepseek-harness/en/reference/subsystems/core)在步骤开始时捕获模型选择。插件避免在 agent/request 或 llm/stream 中更换模型。上游 [dsh-eval](https://github.com/hccccc01333/dsh-eval) 的 0.5.40 运行器使用旧会话解码接口，查找 session.jsonl，附带的历史覆盖配置也与本次锁定宿主的默认权限预设不完全匹配。

因此测试把评测器依赖锁在 `scripts/compat` 内。测试启动器保持新宿主默认审批设置，使用未压缩的 session.v4.jsonl，并在试次临时目录中提供旧文件名副本。评测器库未打补丁。该启动器仅允许已知本地夹具，不能充当通用生产包装器。已有兼容上游导出可直接离线导入，不需要安装其旧运行时。

## 给集成开发者

从本地压缩包测试 Web 安装时，在项目根目录执行以下命令。第二条命令只接收当前版本的压缩包，使用临时 Web 配置，核对实际安装版本、两个绑定入口、HTTP 200、重启和卸载。这个测试不读取线上版本。

~~~sh
npm pack --offline
node scripts/market-smoke.mjs --archive "./dsh-modelops-$(node -p 'require("./package.json").version').tgz"
~~~

在仓库根目录运行 `node scripts/market-smoke.mjs`，用已安装的 DSH 解析本地索引并核对安装参数。核对项目索引指南中的 npm 安装命令。GitHub 压缩包和 npm 索引可以先后发布，分别核对各自的安装版本。加 `--published` 会联网检查 [GitHub 原始索引](https://raw.githubusercontent.com/lishibin/dsh-modelops/main/market/index.json)、图标、npm 元数据和发布时间。加 `--install` 会从 npm 官方源把索引中的版本安装到临时 Web 配置，启动与重启本机服务，核对 HTTP 200、`ctx.modelOps.bind` 和 0.3 起提供的 `ctx.modelOps.bindPlan`，再移除插件。这两项联网检查用于发布后验证，不要求用户提供模型凭据。

需要核对执行者、返工和整项验收时，按[执行方案评测指南](execution-plans.md)使用 `ctx.modelOps.bindPlan`。单会话采集继续使用下方的 `bind`。

安装已有 headless 配置前，建议先在隔离的测试配置验证。以下命令会更改指定的 profile，仅供主动集成被动服务时使用。

```sh
DSH_HOME="$PWD/.modelops/bundle-test" dsh headless --dump-config
DSH_HOME="$PWD/.modelops/bundle-test" dsh plugin --profile headless add "$PWD"
DSH_HOME="$PWD/.modelops/bundle-test" dsh plugin --profile headless remove dsh-modelops
```

插件通过 `ctx.provide('modelOps', ...)` 提供服务。宿主任务所有者在创建专属会话后、发送第一条消息前绑定，在任务结束时取得摘要并释放。

```js
const binding = ctx.modelOps.bind(agent.session, { source, runId, planned })
try {
  // The host owner enqueues its own task and waits for completion.
  await executeOwnedTask()
  await ctx.sessions.flush(agent.session)
  const summary = binding.snapshot(prices)
  return summary
} finally {
  binding.release()
}
```

该摘要确认的是 DSH 有效路线及用量。实际后端字段须由独立的适配器证据提供。使用独立命令时无需往已有 profile 安装任何插件。

## 贡献检查

新适配器先提供可复现的脱敏样例及反例。新策略必须复用相同清单、质量约束和静态对照，并验证没有读取留出集结果。变更费用归集时增加缺字段、重试、嵌入流重复和重复导入测试。禁止提交真实会话、访问令牌、客户源代码或个人工作目录。发布包前运行打包验证，并逐项检查 `npm pack --dry-run` 的清单。
