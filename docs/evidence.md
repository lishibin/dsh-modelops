# 评测接入与证据协议

## 用随包数据走一遍完整流程

以下命令在源码根目录运行，无需网络或 API Key。若已经运行过默认演示，第一条命令会复用相同的输入与结果。

```sh
npm run demo
node src/cli.mjs plan artifacts/demo/fixtures/design.json .modelops/replay
node src/cli.mjs import .modelops/replay light artifacts/demo/fixtures/light.run.json --proof artifacts/demo/fixtures/light.proof.json
node src/cli.mjs import .modelops/replay strong artifacts/demo/fixtures/strong.run.json --proof artifacts/demo/fixtures/strong.proof.json
node src/cli.mjs report .modelops/replay
```

两次报告应得出相同结论。重复导入同一批次会返回 `duplicate: true`。模板里所有字段都有示例，真实仓库请从新的目录和实验编号开始。

## 登记实验

若需要[显式 Auto](auto.md)，在 `plan` 前为每条路线增加 `endpointSha256`。其值由 `dsh-modelops endpoint BASE_URL` 生成。每个试次独立采集的 `actual` 也必须携带匹配的端点指纹，缺失或不一致将计为 `BACKEND_UNVERIFIED`。沿用 v0.1 的无指纹清单仍可做离线评测，开启 Auto 需要重新登记并试跑。

`plan DESIGN.json DIR` 将设计、登记时间、清单指纹及所有分配固化在 `DIR/manifest.json`。每个样例有 `repeats` 次重复，序号从 1 开始，每次分别分配给 light 和 strong。一次模型重试只增加原执行的尝试次数。复测使用新的实验目录。已有目录的实验设计不能原地改写。

| 设计字段 | 约束 |
| --- | --- |
| `kind` | 仓库试验填 `repository`。演示填 `fixture`，始终是草案 |
| `experimentId`、`project`、`snapshot` | 实验和项目用稳定别名，快照用 7 至 64 位小写十六进制版本标识 |
| `verifierVersion`、`pricingVersion`、`expiresAt` | 固定验收器版本、报价时点及 UTC 复核期限。时间格式与 `Date.toISOString()` 相同 |
| `benchmark`、`seed`、`repeats` | 对应上游批次名、随机种子和 `trials`。单个试次用 `trial` |
| `routes.light`、`routes.strong` | 各自记录 provider、model、reasoningEffort、实际后端别名 backend、模型 revision、benchmarkSha256 和 prices |
| `prices` | 每百万 token 的美元单价。未缓存输入、缓存读、缓存写、输出四项均应明确。缺价填 null，不得用 0 代替未知 |
| `tasks` | 每类提供正权重 weight 和关键标记 critical。按类别权重归一化 |
| `cases` | 每项含唯一 id、任务类别 task、需求组 group、split、事先可知的 files 和 lines。避免把执行后得到的补丁统计当作输入特征 |
| `gates` | 质量下限、非劣容差、关键类别容差、最低节省率、P95 上限、独立组数、联合置信度和重采样次数 |

样本按原始需求、关联 Issue 和相似补丁分组。每组只能属于一个任务类别和一个集合。任务集分为 `calibration` 与 `holdout`。额外的 `unknown` 类别不得出现在 tasks 中。组是否真实独立由数据提供者负责。当前版本按冻结分配一次性评估，没有边跑边选样、提前停止或自动排除共享故障的入口。

设计中禁止存放密钥、URL、工单原文、工作目录、客户名及代码。用户可控标识请使用短的英数别名，允许点、下划线、连字符，首位为字母或数字。每个试次都有不可混用的 `runId`，取自 `manifest.json`。分别记录两条路线的上游摘要，模型或 profile 变化可能改变摘要。

## 接受的评测输入

读取 [dsh-eval](https://github.com/hccccc01333/dsh-eval) 0.5.40 的 `EvalRun` JSON，典型上游命令为 `dsh eval run benchmark.yaml --out run.json`。执行前应在评测环境固定实际配置、工作区、验收命令和预算。该命令由上游评测器提供，存在真实调用费用。当前 DSH 宿主与旧评测器的直接兼容限制见[验证记录](validation.md)。

使用上游实际生效的 benchmark 摘要，包含解析后的输入和 CLI 覆盖。可在试跑前用锁定版本的上游读取器计算对应的 `sourceSha256`，避免另加会改变摘要的启动参数。摘要缺失只能做诊断。ModelOps 检查仓库试验的批次时间是否早于登记时间，时间戳本身无法证明整个实验在提交前已冻结。

| 上游字段 | 用途 |
| --- | --- |
| `benchmark`、`benchmarkSha256`、`model`、`trials`、`seed`、`createdAt` | 识别批次、版本和实验路线 |
| `caseInputs[].caseId`、`prompt` | 只保存输入摘要，用于比较两臂是否拿到相同任务 |
| `cases[].caseId`、`trial`、`traceSha256` | 绑定一次执行。缺失项继续保留在分母里 |
| `status`、`timedOut`、`exitCode`、`grade.taskSuccess` | 区分进程完成、超时与验收。仅正则匹配不足以验证代码改动 |
| `metrics`、`pricing` | 按试次核对 steps、retries、四个用量桶、总 token、上下文 token 和 costUsd。latencyMs 是日志范围内的时间 |
| `aggregate`、`grading`、`tracePath`、`tracePaths` | 不用汇总值推算逐项开销，不自动打开路径 |

## 让验收器出具凭据

```sh
node src/cli.mjs proof .modelops/study light light.run.json light.template.json
node src/cli.mjs trace session.v4.jsonl local-source RUN_ID --out trace-summary.json
```

第一条命令只生成空白结构。仓库的独立验收器应将验证结果写入新文件。第二条命令从明确指定的、连续的 DSH JSONL 文件提取最小用量摘要。也支持后缀为 `.zstd` 的相同格式。不要扫描或上传用户的全部会话。多轮交互、分片、无法解码的记录和未知归属均不能作为完整的单任务账单。

| 凭据字段 | 产生方与判定 |
| --- | --- |
| `manifestId`、`arm`、`runDigest`、`verifierVersion` | 模板绑定本清单、本路线和本批次规范化 JSON 摘要。源批次变更后需重新核验 |
| `controls[]` | 每个 caseId 独立自检。正确改动 positive 必须为 true，错误改动 negative 和未改动版本 noop 均为 false |
| `trials[]` | 模板给出 caseId、trial、runId 和上游 traceSha256。每项对应一次已分配执行 |
| `actual` | 由可核实的适配器记录或供应商回执提供 provider、model、reasoningEffort、backend、revision。不能只把计划路线复制到这里 |
| `checked`、`passed` | 目标测试确实执行，结果与上游 grade 一致。检查命令未执行、跳过测试或只有回答正则时不能填成功 |
| `wallMs` | 任务开始至独立验收结束的毫秒数，包括重试与等待 |
| `costComplete` | 验收环境能核实所有相关调用均已计入时才填 true。隐藏重试、子 Agent、未归属的压缩或分类调用有缺口时保持未知 |
| `events` | 可嵌入 trace 输出的完整摘要。有重试时必需。source 应是稳定的来源别名。同一来源、会话、结算序号只计一次 |
| `cancelled`、`environmentError` | 可选布尔值。取消和环境错误单列，保留在分母里 |

信任边界是本机仓库的独立验收器和适配器回执。哈希用于发现误配和修改，不提供第三方签名保证。ModelOps 不执行导入数据中的检查命令，也无法只凭一个 JSON 证明签发者诚信。程序化接入可参考源码中的 `scripts/compat/paired.mjs`。该测试只读取自己启动的本地夹具，不能用于解析任意外来路径。

## 目录与复核

账本以不可变批次保存在 `DIR/ledger`。报告位于 `DIR/reports/<分析指纹>-<文件指纹>`。命令只向选定目录写入派生文件。原始导出可能包含任务文本、答案和绝对路径，应另行保管。报告中仍包含任务别名、实验标识和路线配置，公开前请复核。

- 缺少证明时，先查看 `findings.json`，再为同一原始试次补交有效证明。
- 记录相互冲突时，保留现有证据，核对原始数据。在新目录中恢复同一份预登记清单，只重导核实过的批次。
- 仅报价调整时，复制设计文件，修改价格与报价版本，执行 `dsh-modelops report DIR --current updated-design.json`。保留原账单和选择规则，输出复算预览。
- 模型、端点、验收器、特征、任务或数据边界变化时，旧证据不能直接迁移。重新登记实验并补做受影响的验证。
