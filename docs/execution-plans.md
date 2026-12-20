# 执行方案评测 · v0.3

一次分工包含协调、等待、合并和最终验收。省下执行者的费用之后，整项交付可能仍然更贵。`plans` 在同一批任务上分别测量这两个变化。

| 方案 | 根会话 | 两名只读执行者 | 试跑范围 |
| --- | --- | --- | --- |
| A · 强档单独 | 强档 | 无 | 全部 |
| B · 轻档单独 | 轻档 | 无 | 全部 |
| C · 强档协作 | 强档 | 强档 | 预先确认可分工的任务 |
| D · 轻档协作 | 强档 | 轻档 | 与 C 完全相同 |

**先对比 C 和 A，再对比 D 和 C。** 前一组隔离分工的净影响，后一组测量更换执行路线的影响。最后看 D 对 A、B，以及按需分工在整批留出任务中是否胜过达标对照。C、D 使用相同的协调者、工具边界、拆分模板和合并顺序。模型与推理档位一起更换时，只能解释整条路线的差异。

这是离线实验。CLI 只读写本地实验文件，插件只观察显式绑定的会话。执行任务、隔离工作区、授权子会话和验收由集成方负责。`plans` 不发起模型调用、不分派工作、不写 DSH 配置。版本 2 的报告没有部署入口，所有结论均为 `activatable: false`。

[实测记录](field-study.md)使用 16 道 JavaScript 题，包含 24 次有两名执行者同时工作的真实协作。下方示例使用独立的合成数据。

## 五分钟看完一次实验

使用 Node.js 22.19.0 或更高版本。安装 CLI 后可运行 `dsh-modelops plans demo artifacts/plans`。下面的命令适用于源码目录，无需安装 DSH 或配置 API 密钥。

```sh
npm run demo:plans
node src/cli.mjs plans demo artifacts/v0.3/retain --scenario retain
node src/cli.mjs plans demo artifacts/v0.3/missing --scenario insufficient
```

打开第一条命令输出的 `html` 路径。三个演示使用相同的实验结构。

| 场景 | 预期结果 | 核对重点 |
| --- | --- | --- |
| 默认 `publishable` | `review` | 48 项留出任务中 32 项允许分工。按需分工选择 A、B、D 各 16 次 |
| `retain` | `retain` | 轻档单独就能通过验收，无需为分工额外付费 |
| `insufficient` | `insufficient` | 移除一个执行者的会话，319 / 320 次证据完整。所有节省率和节省区间保持未知 |

这批样例运行了随包发票项目的验收器自检。用量、模型成败和耗时是合成数据。模拟达标只说明计算与门槛按设定工作。

### 使用示例文件从头复算

以下命令先创建清单，再从第一份演示中取出事件和独立证明文件，检查、导入和重建报告。`plans check` 不改动实验目录。命令成功表示文件处理完成，证据是否完整看 `complete`，研究结论看 `gate.verdict`。

```sh
files=artifacts/v0.3/demo/fixtures
study=.modelops/plan-replay
node src/cli.mjs plans init "$files/design.json" "$study"
node src/cli.mjs plans check "$study" "$files/run.json" --proof "$files/proof.json"
node src/cli.mjs plans import "$study" "$files/run.json" --proof "$files/proof.json"
node src/cli.mjs plans report "$study"
```

0.3 系列的命令行入口是 `dsh-modelops plans`。已在[独立 DSH 配置](auto.md)加载同一版本时，也可以用 `dsh modelops plans`。从 0.2.0 升级时，原有单模型评测和 Auto 命令仍然可用。新旧实验请使用不同目录。

## 在自己的仓库登记实验

[小型设计样例](../examples/execution-plan.json)展示任务字段和分工边界。它只有一组校准需求和一组留出需求，故意达不到样本门槛。也可以复制演示的 `fixtures/design.json`，替换所有模拟信息。

1. 设 `kind` 为 `repository`，登记不可变提交 `snapshot`、实验别名、宿主、价格和验收器版本、截止时间。仓库试跑必须在本次登记之后开始。`featureVersion` 固定为 `execution-v1`。`dshVersion` 和 `evalVersion` 继承 0.2 的兼容版本。v2 读取自己的回执格式。
2. 登记 `routes.strong` 和 `routes.light`。每条路线包含供应商、模型、推理档位、后端别名、修订版、端点指纹、基准摘要及四档美元单价。端点可以在本地用 `node src/cli.mjs endpoint BASE_URL` 计算。价格未知填 `null`，免费价格明确填零。
3. 预先冻结 `execution`。`configurationSha256` 对应脱敏宿主配置和工具授权，`splitSha256` 对应分工模板、人数、职责、合并顺序和交付方式，`verifierSha256` 对应验收程序及其配置。`followUpMs` 是首次验收后追踪同一需求返工的毫秒数，范围 0 至 365 天。零表示不观察后续返工。
4. 登记任务类别权重、关键类别、质量和成本门槛、样本量、重复次数、随机种子与分组。相同原始需求的变体使用相同 `group`，只能属于同一类别和同一划分。请求内容用 `inputSha256` 绑定，不写入提示词。相同输入摘要不得跨组。已知任务分 `calibration` 和 `holdout`，未知类别用 `unknown` 独立汇总。
5. 若有现行 v0.2 路由，将其 `reportVersion`、`strategy`、`threshold`、`fixedByTask`、`fixedVerified` 五个字段登记到 `incumbent`，类别集合须匹配。仅复用决策规则，两条底层模型路线和价格以本次实验为准。`incumbent: null` 表示在校准集上重新拟合 v0.2 规则，报告会注明来源。

所有指纹均使用小写十六进制 SHA-256。实验各方应事先约定输入字节与规范化方式。清单、批次的指纹由本包按排序后的 JSON 对象键计算，数组保留顺序。摘要可以发现意外改动，无法证明提供者诚实。

| 任务字段 | 可以分工的值 | 未满足时的行为 |
| --- | --- | --- |
| `parts` | 至少 2 | 单一目标只比较 A、B |
| `coupled` | `false` | 涉及共享事务、强依赖或需要顺序写入时不分工 |
| `independentChecks` | `true` | 每个子目标应有独立检查，最终还须完整验收 |
| `readOnlyWorkers` | `true` | 子会话的有效工具权限必须只读 |
| `delegationAllowed` | `true` | 数据边界、两条执行路线和子会话均已获授权 |

任一边界为 `null` 或类别未知时，清单只安排 A、B，并记录排除理由。文件数和行数用于规模排序，不能作为授权或任务能拆分的证据。A、B 自身也需要合法可用的路线。若基础路线无权接触该输入，集成方应停止试跑。

```sh
node src/cli.mjs plans init design.json .modelops/study-v2
node src/cli.mjs plans template .modelops/study-v2 trial-template.json
```

`manifest.json` 登记每次试跑的 `caseId`、`trial`、`arm` 和 `runId`。在同一样例和重复号内，按包含实验种子的标识摘要确定执行顺序。遵循该顺序，从同一干净快照分开执行。首轮启动时间与顺序冲突会标记 `ORDER_MISMATCH`。不能把 A、B 的旧轨迹拼成 C、D。`trial-template.json` 仅含分配及预期角色，空值需要实测后填写。

CLI 单个输入文件上限为 64 MiB。大批次可在 `plans template` 后附加 `--offset 0 --limit 100` 只取前 100 次分配，再用新文件名和 `--offset 100 --limit 100` 取下一批。每批独立生成证明，导入时按 `runId` 归并，导入先后顺序不影响核算。

## 绑定一轮 DSH 会话

在[已验证的 DSH 版本](validation.md#兼容范围)上，把设计中的 `dshVersion` 设为实际宿主版本，再生成清单。在 Cordis 插件中注入 `modelOps`。调用方在发送第一条用户消息前，对专属的新会话调用以下函数。`manifest` 是读取的完整清单，`allocation` 来自它的 `allocations`，`round` 从 0 开始。示例的 `executeAndJoin` 由宿主集成提供。

```js
async function observe(ctx, manifest, allocation, round, agent, executeAndJoin) {
  const binding = ctx.modelOps.bindPlan(agent.session, {
    source: 'local-runner',
    manifest,
    runId: allocation.runId,
    round,
  })
  try {
    await executeAndJoin()
    await agent.whenIdle()
    await ctx.sessions.flush(agent.session)
    return binding.snapshot()
  } finally {
    binding.release()
  }
}
```

在失败或取消路径上，也要先等待已发调用完成对账并保存快照。发生异常时不可删掉相应分配。用户的普通会话、续接会话、已有输入的会话不参与。`bindPlan` 和既有 `bind` 之间共享新会话检查。

- C、D 要求同进程本地 `spawn`、一层、两名新执行者、在根会话首轮内等待两者返回。建议 `delivery: 'caller'`。回调依据 `parentSessionId` 和启动 `runId` 配对。`worker1`、`worker2` 按启动次序编号，允许反向完成。
- `snapshot()` 返回一条 `rounds[]` 记录。根会话 `slot` 为 `root`。父级摘要、启动摘要和各会话摘要用于对账。缺失子会话、额外或嵌套分工、多轮交付、晚到、冲突事件或未结束调用都会留下缺口。
- 服务不变更工具权限，也不替调用方做授权。通过单独的调度和权限记录确认实际路线与只读边界。只保留任务别名、摘要、计数、时间和核对结果。仓库维护者需要自行保护原始输入文件和验收记录。CLI 不执行传入文件中的命令，也不扫描其他会话。
- 源码中的 `scripts/plans-probe.mjs`展示了隔离适配器和两名执行者的事件对账。源码目录运行 `npm run smoke:plans`。它不会使用真实凭据。安装包仅包含运行时和示例。

## 独立验收与对账

采集方把每轮 `snapshot()` 放在对应试跑的 `rounds` 数组内，将实际输入摘要放在 `inputSha256`。每次返工都用新根会话，递增 `round` 并保持同一 `runId`。`roundId` 和 `slotId` 可从 `dsh-modelops/core` 导入，也可以直接保留快照中的标识。然后生成空白证明。

```sh
node src/cli.mjs plans proof .modelops/study-v2 run.json proof.json
```

独立验收器核对 `runDigest` 和清单，依据自己的记录填写 `proof.json`，不要照抄预期值。重新编辑 `run.json` 后必须重新生成对应证明。证明模板拒绝覆盖已有文件。

| 证明层级 | 填写依据 |
| --- | --- |
| 批次 | 实际 `snapshot` 和三个协议摘要。每个 `caseId` 的正确版本通过 `positive=true`，错误版本与无改动版本分别为 `negative=false`、`noop=false` |
| 试跑 | `observedUntil` 为观测截止时间，`interventions` 为累计人工介入次数，`humanMs` 为实测人工毫秒数，未测填 `null` |
| 每轮 | `checkedAt` 是整项验收结束时间。独立核验结果后设 `checked=true`。`outcome` 只能为 `pass`、`fail`、`error`、`timeout`、`cancelled` 或 `blocked`。完整核对在途请求、失败与重试后填写 `costComplete` |
| 会话 | 记录 `slot`、原始会话 ID 的 SHA-256 `session`、子级启动 ID 的 SHA-256 `activationId`（根为 `null`）、实际请求次数 `dispatches`、实际只读状态 `readOnly`，以及 `actual` 和 `usage` |
| 实际调度 | `actual` 包含 `provider`、`model`、`reasoningEffort`、`backend`、`revision`、`endpointSha256`。所有调用必须属于同一登记路线，发生中途切换需停止作为完整试跑使用 |
| 独立用量 | `usage` 分列 `inputTokens`、`cacheReadTokens`、`cacheWriteTokens`、`outputTokens`。推理 token 已计入输出，避免重复累加。每个会话的实付 `paidUsd` 和同单位订阅消耗 `subscriptionUnits` 可留空。不能把父级含子级的总额再算一次 |

所有绝对时间用 Unix 毫秒。返工必须在首次验收后的观察期内启动。上轮结束到下轮开始的等待时间计入整项耗时。每次试跑的最终成功最多记一次。提前导入阶段证据时，`FOLLOW_UP_PENDING` 会阻止给出节省结论。只有早期记录仅缺观察期、后续批次保留逐轮证据且时间顺序一致时，才允许追加同一试跑。其他相互矛盾的回执均进入冲突状态。

```sh
node src/cli.mjs plans check .modelops/study-v2 run.json --proof proof.json
node src/cli.mjs plans import .modelops/study-v2 run.json --proof proof.json
node src/cli.mjs plans report .modelops/study-v2
```

预检中 `missing` 包含计划内尚未提交的分配，`incomplete` 包含所有存在缺口的分配。重复导入同一文件不会多记账。账本按内容摘要追加保存。更正前应先预检，未经核实的空白证明不宜写入正式实验。对已落账的实质冲突，保留记录，重新登记并复测。缺价、冲突、无法核对的调度或验收、未登记行和过期实验都会阻止节省结论。

## 如何解读报告

- **可分工子集**只对相同样例和重复号的 A/B/C/D 计算点估计。正节省率表示候选的每成功任务成本较低。子集效应供解释，不独立决定是否采用分工。
- **整批策略**在全部留出项上比较 A、B、可分工时用 C 或 D、按类别选单模型、按类别选方案、v0.2 路由和按需分工。C、D 遇到不可拆任务回退到校准集选好的类别单模型。按需分工遇到不可拆任务沿用 v0.2 路由。
- **选择规则**仅用校准集选择。候选包含不分工，以及对预先允许的任务，在 `floor(2 × log2(files + 1) + log2(lines + 1))` 高于某阈值时使用 C 或 D。先过质量和延迟约束，再最小化每成功任务成本。同等成本优先沿用原规则。
- **计费**按每次试跑的全部会话及重试分别套用冻结的四档单价。每成功任务成本等于按类别权重汇总的平均整项费用除以同权重的最终通过率。失败、取消、超时都留在分母，零成功或费用不全时成本未知。价目表与实付、订阅、人工耗时分列。P95 使用根任务开始到最终验收结束的墙钟时间，排除验收结束后纯观察的等待时间。
- **统计门槛**按任务类别分层，按原始需求组配对重采样，同组变体和重复一起抽取。对所有整批策略的通过率、相对 A 的非劣界限、关键类别、P95 及候选节省率分配联合误差预算。未满足每类独立组要求、可分工组不足、区间跨越门槛或重采样次数不足时，不能通过人工评审门槛。样本规模应按另一次预试验的波动预先制定。
- **报告结论**里，`review` 表示达到人工评审条件，`retain` 表示有证据支持保留原方案，`insufficient` 表示证据不足。仅当候选质量与延迟达标、节省率下界对每个达标对照均达到预设门槛时，才会给出 `review`。

输出目录里有 `report.html`、`report.md`、`report.json`、`findings.json` 和 `decisions.json`。异常清单可定位缺口。逐项选择记录包含规模分数、阈值、排除原因、选择理由和每种策略使用的方案。例如 `COUPLED` 表示目标相互依赖，`AT_OR_BELOW_CUTOFF` 表示规模未超过分工阈值，`DELEGATE` 表示离线规则会选择分工。原始需求标识应使用脱敏别名。报告中不会包含可执行策略、访问令牌或会话原文。
