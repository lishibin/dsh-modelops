# DSH ModelOps

[![DSH Market 已收录](https://raw.githubusercontent.com/2BingLing/dsh-market/master/assets/readme/badge-listed-zh.svg)](https://dsh.market/)

**[DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 非官方社区插件** · [npm](https://www.npmjs.com/package/dsh-modelops) · [插件索引与安装](https://github.com/lishibin/dsh-modelops/tree/main/market) · [社区讨论](https://github.com/deepseek-ai/deepseek-harness/discussions/15408) · [English](docs/english.md)

同样是修复缺陷，改 12 行代码和跨模块重构值得用同一个模型吗？ModelOps 在同一批代码任务上比较单模型、按任务固定分流和动态阈值，给出验收通过率、每成功任务成本和 P95 延迟。遇到证据不全或单模型已经足够划算时，报告会说明原因。

**Auto 需要显式启动。** 默认在本地评测，普通聊天和手选模型保持原样。只有在独立 DSH 配置中执行 `run`，才会为一项新任务选定模型并发出请求。执行可能产生费用和工具副作用。模型调用和工具权限沿用 DSH。插件不代理凭据，离线评测不会改动现有 DSH 配置。

[启用与停用 Auto](docs/auto.md) · [接入真实评测](docs/evidence.md) · [计算口径](docs/method.md) · [验证与贡献](docs/validation.md)

## v0.3 · 什么时候值得分工

同一强档模型带两名执行者，能比单独完成更划算吗？换轻档执行者，又能省下多少？安装下方的独立 CLI 后，运行 `dsh-modelops plans demo artifacts/plans`，打开命令返回的 HTML 路径。演示使用合成数据，无需凭据。

报告单独比较可分工任务上的四种方案，再把不能分工的任务加回去，检验分工规则是否胜过单模型、固定策略与 v0.2 路由。按整项交付核算协调、执行、重试和返工。回执不全时不展示节省率。实验不会自动分派工作，也不能启用 Auto。

**实测结果**　在 [16 道 JavaScript 题](docs/field-study.md)中，6 道可分工的留出题用 Flash 单独执行和 Pro 带两名 Flash 都通过了 6/6。后者每成功一题的估算成本为前者的 19.1 倍。此次采用固定拆分和整题复核，结论限于这批题。

[查看三种结论和接入步骤](docs/execution-plans.md) · [查看设计样例](examples/execution-plan.json)

## 安装 DSH 插件

只想先看报告？直接跳到[离线体验](#离线体验)。需要接入会话用量的开发者，可在 DSH `0.2.2-rc.5` 中执行以下命令。它会修改目标 Web 配置，建议先在测试配置试用。

**安装指定版本 v0.3.0**　从 GitHub Release 下载 [dsh-modelops-0.3.0.tgz](https://github.com/lishibin/dsh-modelops/releases/download/v0.3.0/dsh-modelops-0.3.0.tgz)，在下载目录执行 `dsh plugin --profile web add "$PWD/dsh-modelops-0.3.0.tgz"`。需要新接口 `bindPlan` 时请选择该版本。

**安装 npm 最新可用版**　以下命令随 npm 的 latest 标签走。可先运行 `npm view dsh-modelops version --registry=https://registry.npmjs.org/` 核对版本。

```sh
dsh plugin --profile web add dsh-modelops
```

图形界面显示各自索引中的版本，安装前请核对版本号。

- **已安装 [DSH Plugin Hub](https://dsh-plugin.org/zh/plugins/lishibin/dsh-modelops)**　进入「设置 → 插件市场」，搜索 `ModelOps`，核对作者 `@lishibin` 后点击「安装」。[查看搜索结果](https://github.com/lishibin/dsh-modelops/blob/main/market/hub-zh.png)
- **自定义索引**　在「插件 → 发现」添加[项目索引](https://raw.githubusercontent.com/lishibin/dsh-modelops/main/market/index.json)，搜索 `dsh-modelops` 并安装。看到「已安装」后，点击[「立即启用」](https://github.com/lishibin/dsh-modelops/blob/main/market/enable.png)。

插件提供 Cordis 服务 `ctx.modelOps`，只采集集成方显式绑定的新会话用量。普通聊天保持原样，Web 端没有新增面板。评测报告与 Auto 需要独立 CLI。详见[安装和移除](https://github.com/lishibin/dsh-modelops/tree/main/market)及[服务接入示例](docs/validation.md)。

## 离线体验

先下载 [dsh-modelops-0.3.0.tgz](https://github.com/lishibin/dsh-modelops/releases/download/v0.3.0/dsh-modelops-0.3.0.tgz)，在下载目录执行以下命令，全局安装独立 CLI 并生成模拟报告，需要 Node.js 22.19 或更高版本。无需 DSH、API 密钥或真实模型。也可以在[空目录内体验](https://github.com/lishibin/dsh-modelops/tree/main/market#用同一份任务复现选模)，避免全局安装。

```sh
npm install --global ./dsh-modelops-0.3.0.tgz
dsh-modelops plans demo artifacts/plans
dsh-modelops demo artifacts/demo
```

[GitHub Release](https://github.com/lishibin/dsh-modelops/releases/tag/v0.3.0) 还提供报告包、源码和 SHA256SUMS。下面的源码命令在仓库根目录执行。已安装的用户可以把 `node src/cli.mjs` 换成 `dsh-modelops`。

两条演示命令各返回一个 `html` 路径。第一份报告比较单模型和协作，第二份报告比较单模型和分流。下图来自第二份模拟报告。两种分流方案都通过了 72 个留出任务，固定分流每成功任务花费 0.070 美元，动态方案为 0.055 美元。换一组输入，[轻档单模型就能达到同样的效果](https://github.com/lishibin/dsh-modelops/blob/main/market/retain.png)。这里的模型结果和计费都是模拟值，无法据此推算真实节省金额。

![模型性价比报告示例，比较单模型、固定分流和动态阈值](https://raw.githubusercontent.com/lishibin/dsh-modelops/main/market/compare.png)

## 先看一份报告

源码目录内无需安装运行依赖。

```sh
npm run demo
```

命令输出本机的 HTML 和 JSON 路径。用浏览器打开 `report.html`，同目录还包含 Markdown 报告、核对清单、策略草案和配置差异。完整演示会生成 288 项预分配记录，并将两条路线放在同一批任务上比较。

| 本地示例 | 预期判断 | 这个示例检验什么 |
| --- | --- | --- |
| `npm run demo` | 可发布，模拟草案 | 动态方案对所有可行对照都达到节省门槛 |
| `node src/cli.mjs demo artifacts/retain --scenario retain` | 保留基线 | 单模型足够划算 |
| `node src/cli.mjs demo artifacts/missing --scenario insufficient` | 证据不足 | 漏掉一项也不能宣称完整节省 |
| `node src/cli.mjs demo artifacts/borderline --scenario borderline` | 证据不足 | 节省率点估计有吸引力，区间下界仍未达标 |

这些示例在随包的小型发票项目上运行验收器自检，模型结果、费用和时间均为模拟值。示例永远保持 `DRAFT`。同目录重复运行不会重复计费或覆盖改过的报告。

## 对比同一任务的两种选择

```sh
npm run demo:auto
```

在[示例任务](examples/task.json)里，改动涉及 1 个文件和 12 行代码。按类别固定分流会把局部修复交给强档。阈值策略读到改动规模较小，选择轻档。按示例用量，两者的预估费用分别为 0.10 和 0.01 美元。这个单项差额不能用来推算仓库节省率。两次模拟都不会调用模型。

真实使用时，先登记两条路线的端点指纹，完成独立验收和留出集评估。然后通过 `review` 复核、`activate` 确认，逐项 `preview` 和 `run`。使用 `suspend` 暂停。详见[操作指南](docs/auto.md)。

## 作为 DSH 插件运行

宿主验证版本为 `@deepseek-ai/dsh@0.2.2-rc.5`。下列命令会在指定的新目录里创建一个独立配置，引用当前安装目录的插件文件。每条命令的 `DSH_HOME` 仅对本次进程生效。

```sh
node src/cli.mjs profile .modelops/home
DSH_HOME="$PWD/.modelops/home" dsh modelops demo artifacts/inside-dsh --scenario retain
DSH_HOME="$PWD/.modelops/home" dsh modelops report artifacts/inside-dsh
```

已有目录会被拒绝。移动项目后可另建独立配置。若用 npm 安装本地压缩包，可将 `node src/cli.mjs` 换成安装生成的 `dsh-modelops` 命令。

## 用自己的数据

1. 从 [设计模板](examples/design.json) 制作仓库清单，在执行前登记模型、价格、样本、分组、验收器和发布门槛。要用 Auto，请先按[端点登记说明](docs/auto.md)为每条路线补充 `endpointSha256`。
2. 在受控环境中独立试跑两条路线。支持的逐试次格式来自 [dsh-eval 0.5.40](https://github.com/hccccc01333/dsh-eval)。两条路线需要各自的 `run.json`，并由仓库验收器提供独立证据。
3. 导入并复算。下面假设输入文件已按[证据协议](docs/evidence.md)准备好。若尚无独立凭据，可省略 `--proof`，报告只给出诊断。

```sh
node src/cli.mjs plan design.json .modelops/study
# Run the two registered evaluations after plan and before import.
node src/cli.mjs import .modelops/study light light.run.json --proof light.checks.json
node src/cli.mjs import .modelops/study strong strong.run.json --proof strong.checks.json
node src/cli.mjs report .modelops/study
```

`dsh-eval` 的历史运行器使用旧式会话文件名。已测试的导入格式与宿主版本分别锁定，二者直接组合存在兼容限制。仓库中提供带版本适配的隔离验证，详见[验证说明](docs/validation.md)。

## 如何读结论

| 字段 | 含义 |
| --- | --- |
| `gate.verdict` | `publishable`、`retain` 或 `insufficient` |
| `gate.bestStatic` | 最低成本的已达标静态对照。可能是单模型 |
| `stats` 和 `ci` | 留出集的加权结果和按需求组配对的联合区间 |
| `audit` | 费用覆盖、未知结果、冲突、清单外记录和缺口 |
| `package.state` | 草案、已验证或证据已过期。所有输出的 `activatable` 均为 `false` |

报告命令退出码 0 只表示生成成功。`policy.json` 始终是只读评估产物，Auto 单独复核原始账本。预算只做预估和告警。自动灰度、硬预算、会话中途换模和普通聊天接管均未启用。

## 开发

```sh
npm ci --ignore-scripts
npm test
npm run check
```

宿主、打包和兼容性验证均使用隔离目录，不需要 API Key。详见 [测试矩阵](docs/validation.md)。项目采用 [Apache-2.0](LICENSE)。

## 社区

欢迎在 [DSH 展示帖](https://github.com/deepseek-ai/deepseek-harness/discussions/15408) 分享你判断任务通过的标准，或在 [Issues](https://github.com/lishibin/dsh-modelops/issues) 提交可复现的问题。请先清除 API 密钥、会话内容和私有仓库信息。

[![Listed on Awesome DeepSeek Harness](https://raw.githubusercontent.com/Dominic789654/awesome-deepseek-harness/main/assets/badge-listed.svg)](https://github.com/Dominic789654/awesome-deepseek-harness)

本项目授权 [DSH Plugin](https://dsh-plugin.org/) 收录本仓库，并在该站展示插件信息。
