# 为单个 DSH 任务选择模型

v0.2 在单独的 `modelops` 配置中运行。每次启动都创建一个新会话，模型和推理档位在入队前确定。只有 `dsh modelops run` 会提交任务。正常聊天、已有会话、手选模型和默认 headless 入口保持原样。

## 先离线体验

源码目录中运行 `npm run demo:auto`。若通过 npm 安装，先把下面的任务保存到 `task.json`，再运行三条命令。

```json
{
  "runId": "invoice-fix-001",
  "task": "local-fix",
  "files": 1,
  "lines": 12,
  "requirement": {
    "context": 16384,
    "tools": ["read", "edit"],
    "modalities": ["text"]
  },
  "estimate": {
    "inputTokens": 8000,
    "outputTokens": 1000
  }
}
```

```sh
dsh-modelops demo artifacts/demo
dsh-modelops simulate artifacts/demo task.json
dsh-modelops simulate artifacts/demo task.json --strategy fixed-by-task
```

`simulate` 解释拟选路线及预估费用，不核对在线授权，始终返回 `executable: false`。示例数据不能启用 Auto。想在隔离的 DSH 里体验整个执行过程，可以从源码运行 `npm run smoke:auto` 和 `npm run smoke:transport`。它们只使用模拟服务，执行完会清理临时目录。

## 1. 登记实际评测

宿主验证使用 Node.js 24.22.3。运行 `dsh --version`，确认结果属于[已验证的四个版本](validation.md#兼容范围)。先确认自己的 DSH 已配置好候选模型。插件没有单独的凭据配置。以下示例假定 `dsh-modelops` 和 `dsh` 均可直接执行。

在[实验设计](evidence.md)中将 `kind` 设为 `repository`，将 `dshVersion` 设为当前 DSH 的完整版本号，使用真实仓库、验收器与样本。对每个已授权的 API 基地址执行以下命令。地址只填适配器配置的根路径，不加请求方法路径、密钥、查询串或片段。

```sh
dsh-modelops endpoint https://api.deepseek.com/anthropic
```

把返回的 `endpointSha256` 加到对应的 `routes.light` 和 `routes.strong`。计算方式为 URL 规范化、去掉末尾斜杠后取 UTF-8 字符串 SHA-256。两路线可使用同一基地址。按实际注册情况填写明确的 `provider`、`model`、`reasoningEffort`、`backend`、`revision` 和价格。DSH 自带的 DeepSeek API 适配器使用 `deepseek-official`。有默认推理档位的模型必须显式指定已验证的档位。

先 `plan`，再执行两组受控评测，并用 `import` 导入每条路线的独立验收凭据。凭据里的 `actual.endpointSha256` 来自实际适配器观测。不要把清单中的值照抄为执行证据。缺少端点指纹、费用、独立验收或留出样本会阻止启用。完整步骤见[证据协议](evidence.md)。

切换宿主版本时，请在新目录重新登记实验、采集证据并审批策略。旧策略若省略 `dshVersion`，按 `0.2.2-rc.5` 处理。当前宿主与证据版本不符时，Auto 会在发送模型请求前以 `HOST_VERSION_MISMATCH` 弃权。

## 2. 为项目建独立配置

在要执行任务的仓库根目录操作。每个项目使用独立控制目录。将 DSH 配置、插件安装位置、凭据和控制目录放在任务工作区以外，避免任务写入影响控制文件。建议也把原始证据放在工作区外。下例的 `STUDY` 指向已导入真实配对数据的目录。

```sh
STUDY="$HOME/modelops-studies/invoice"
CONTROL="$HOME/.dsh-modelops/invoice"
PROFILE="$HOME/.dsh-modelops/profiles/invoice-v02"
dsh-modelops profile "$PROFILE"
dsh-modelops access "$STUDY" "$CONTROL"
DSH_HOME="$PROFILE" dsh modelops catalog "$CONTROL"
```

`profile` 要求新目录。它只引用当前插件的绝对位置。这个独立配置使用 DSH base，不启动默认 runner、自动标题模型、热更新、子 Agent 和工作流工具。它沿用 DSH 工具审批与沙箱设置，不复制原配置或凭据。若需要专门的 provider 配置，请在这个 DSH 环境独立设置。内置适配器可使用 DSH 支持的启动环境。

`access` 创建仅当前用户可访问的目录，默认拒绝所有路线。它用当前工作目录的规范路径摘要绑定项目。确保当前检出代码属于评测适用范围，插件不会自行切换分支或检查 Git 的工作树差异。

核对 `catalog` 输出和 `$CONTROL/access.json`，再用编辑器明确授权。

| 字段 | 设置方法 |
| --- | --- |
| `allowedRoutes` | 只列可用路线，例如 `["light", "strong"]`。每次回退也检查该列表 |
| `routes.*.authorized`、`dataAllowed` | 仅当调用权限和项目数据边界都已核实才同时设为 true |
| `routes.*.context` | 经核实的上下文上限，单位为 token。默认 0 无法接收任务 |
| `routes.*.tools`、`modalities` | 填该模型已验证的能力。例如 `["read", "edit"]` 和 `["text"]`。工具列表用于能力匹配，实际工具执行权限仍由 DSH 控制 |
| `validUntil` | 授权截止时间，使用 UTC ISO 格式。策略证据的过期时间仍会独立检查 |
| `warningUsd` | 单任务告警值，例如 0.05。null 关闭金额告警。未知费用仍会标记为未知 |

`catalog` 只读取本地已注册的提供方和配置元数据。工具列表为当前声明与 DSH 已注册工具的交集。它不能证明供应商实际处理请求的后端版本。其他提供方需由受信任的 Cordis 插件提供同步 `modelOpsCatalog.lookup(provider, model)`。返回值需给出 provider、model、backend、revision、endpointSha256、context、tools、modalities、efforts 和 defaultEffort。未能核对的路线会被排除。接口示例见源码 `scripts/recording-adapter.mjs`。

## 3. 审核并确认一个版本

```sh
dsh-modelops review "$STUDY" "$CONTROL" --strategy calibrated-pair
```

| 策略 | 适用情况 |
| --- | --- |
| `calibrated-pair` | 留出集质量与延迟通过，对所有可行静态对照都达到最低节省门槛 |
| `fixed-by-task` | 采用经留出集验证的按任务固定分流 |
| `light` 或 `strong` | 采用通过静态质量、延迟和费用检查的单模型 |

检查输出的策略、阈值、固定映射、价格、授权与截止日期。将下方占位符替换为输出中的完整 `version`。仅在认可该策略后执行。

```sh
dsh-modelops activate "$CONTROL" --confirm VERSION
dsh-modelops status "$CONTROL"
```

启用时会读取实验清单和账本重新计算。单独修改报告文件没有效果。`ACTIVE` 表示项目已确认此版本，每项任务仍需通过实际能力和授权检查。放宽已确认的权限需重新审核。收紧权限会约束下一次检查。已过期或源账本发生变化的版本会停止接收任务。

## 4. 预览并执行一项任务

任务文件只接受上文列出的结构化字段。每次独立执行都使用新的 `runId`。上下文需求应计入系统提示、工具定义、任务内容和预计输出。可省略 `estimate`，或另外指定 `cacheReadTokens`、`cacheWriteTokens`。未缓存输入单列，输出包含推理 token。

```sh
DSH_HOME="$PROFILE" dsh modelops preview "$CONTROL" task.json
```

`FILES_LINES_V1` 使用文件数和行数生成排序分。少一项特征时，先尝试已经验证的固定分流，否则只尝试强档基线。未知类别也只尝试基线。候选不合规时重新检查基线，均不合规时返回 `NO_ELIGIBLE_ROUTE`，不入队。预算显示为美元预估和告警，不提供硬上限。

**下面的命令会向 DSH 提交真实任务，可能收费并执行工具。** 将任务正文保存在本机的 `prompt.txt`。核对预览中的 `selection`、`budget`、`rejects` 和任务元数据后，用该次输出的完整 `confirm` 替换占位符。

```sh
DSH_HOME="$PROFILE" dsh modelops run "$CONTROL" task.json --confirm PREVIEW_HASH < prompt.txt
```

确认值绑定任务元数据、策略版本、授权、能力和选模结果。正文通过标准输入传入，最多 1 MiB，不参与评分或确认摘要。插件把最终回答返回给调用方，账本不保存正文、回复、工具输出或凭据。DSH 原有会话持久化仍然有效。

执行中同一任务固定一条路线。每次受控模型请求前重查授权。暂停、权限撤销或路线变化时停止受控调用，不自动换模重试。Ctrl+C 请求取消。不明结果先对账，同一 `runId` 不会再次入队。若程序中断只留下认领记录，状态为 `PENDING_RECONCILIATION`。核实原任务和工具副作用前不要换编号重跑。运行成功返回 0，参数或配置错误返回 1，拒绝执行或未正常完成返回 2。

## 5. 验收与对账

```sh
dsh-modelops receipt "$CONTROL" invoice-fix-001
dsh-modelops proof-run "$CONTROL" invoice-fix-001 empty-check.json
```

`COMPLETED` 表示模型完成对话。新任务的验收结果默认为 `UNVERIFIED`。让仓库的独立验收器填好模板另存为 `checked.json`，保留原始回执摘要、会话摘要和验收器版本。检查记录摘要填入 `checkSha256`。自检须让正确改动通过，错误和未改动版本失败。填写 `checked`、`passed` 和端到端 `wallMs`。没有执行目标检查时令 `checked` 为 false，`passed` 为 null。

`actual` 只能填独立观测到的名称、推理档位、后端、版本和端点指纹，形状与[评测协议](evidence.md)一致。无法核实则保留 null 并设 `costComplete` 为 false。DSH 请求头本身不能证明最终后端。只有确认所有费用来源都已覆盖时才填 true。

```sh
dsh-modelops accept "$CONTROL" checked.json
dsh-modelops ledger "$CONTROL"
```

重复录入相同凭据只算一次，冲突凭据会被拒绝。所有认领任务均进入分母，包括未知和中断。被拒绝且从未认领的预览不会进入分母。实际观测费用 `observedUsd` 与完成核对数 `billed` 分列。零成功或费用不完整时，`costPerSuccess` 为 null。账本只描述已执行的任务，不能单凭它估计另一条路线的节省。

## 6. 影子比较、暂停和回滚

```sh
dsh-modelops compare "$CONTROL" VERSION_A VERSION_B
DSH_HOME="$PROFILE" dsh modelops shadow "$CONTROL" task.json VERSION_B
dsh-modelops suspend "$CONTROL"
```

`shadow` 在本地比较当前与候选策略，不提交任务。暂停会阻止新任务和在途任务的后续受控请求，无法撤回已经发出的请求或工具副作用。恢复或回滚时用完整目标版本重新执行 `activate`，重新核对授权和证据。普通版本切换仅影响新任务。

只改报价时，在新设计文件中更新价格和 `pricingVersion`，同时核对控制文件的新报价。用 `review "$STUDY" "$CONTROL" --current updated-design.json` 重新计算所有方案。历史账单和原阈值保持不变。通过后另行确认新版本。模型、后端、端点、特征或验收器变化时需要重新评测。

## 升级与卸载

v0.1 的报告和离线导入仍可用。无端点登记的旧实验不能启用 Auto。升级时用新的 `PROFILE` 路径重新执行 `profile`，不要覆盖已有 DSH 配置。卸载前暂停任务并保留需要的账本。全局安装可执行 `npm uninstall --global dsh-modelops`，独立配置和本地数据由使用者保管。曾给现有 headless 环境安装过被动 bundle 的用户可按[卸载说明](validation.md)移除。
