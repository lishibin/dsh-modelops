# DSH ModelOps

给同一批代码任务试跑两个模型，找出值得降档的任务。ModelOps 比较每个成功任务的完整成本、验收通过率与 P95 延迟，同时保留单模型、按任务固定分流和动态阈值三个选项。

**v0.1 是本地只读插件。** 它读取指定的评测数据，输出可审阅的策略草案。普通对话不会自动参与试验。它不代理凭据，不调用商业模型，不更改现有 DSH 配置，也不自动切换模型。

[English](docs/english.md) · [接入真实评测](docs/evidence.md) · [计算口径](docs/method.md) · [验证与贡献](docs/validation.md)

## 先看一份报告

使用 Node.js 22.19 或更高版本。源码目录内无需安装运行依赖。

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

## 作为 DSH 插件运行

宿主验证版本为 `@deepseek-ai/dsh@0.2.2-rc.5`。下列命令会在指定的新目录里创建一个独立配置，引用当前安装目录的插件文件。每条命令的 `DSH_HOME` 仅对本次进程生效。

```sh
node src/cli.mjs profile .modelops/home
DSH_HOME="$PWD/.modelops/home" dsh modelops demo artifacts/inside-dsh --scenario retain
DSH_HOME="$PWD/.modelops/home" dsh modelops report artifacts/inside-dsh
```

已有目录会被拒绝。移动项目后可另建独立配置。若用 npm 安装本地压缩包，可将 `node src/cli.mjs` 换成安装生成的 `dsh-modelops` 命令。

另一种用法是在已有 headless 集成中安装被动的 Cordis 服务。它只采集任务所有者显式绑定的新会话。独立 CLI 无需这一步，普通 headless 会话不会自动生成报告。安装及移除方法见[宿主验证说明](docs/validation.md)。

## 用自己的数据

1. 从 [设计模板](examples/design.json) 制作仓库清单，在执行前登记模型、价格、样本、分组、验收器和发布门槛。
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

命令退出码 0 只表示命令执行成功。是否值得试用请看报告结论。线上 Auto、灰度发布、预算硬限制和跨模型接续留待后续版本。

## 开发

```sh
npm ci --ignore-scripts
npm test
npm run check
```

宿主、打包和兼容性验证均使用隔离目录，不需要 API Key。详见 [测试矩阵](docs/validation.md)。项目采用 [Apache-2.0](LICENSE)。
