import { json } from './util.mjs'
import { html } from './html.mjs'

export const labels = {
  strong: '强档单模型',
  light: '轻档单模型',
  fixed: '按任务固定分流',
  adaptive: '动态阈值路由',
}
export const verdicts = { publishable: '可发布', retain: '保留基线', insufficient: '证据不足' }
const explanations = {
  ALL_GATES_PASS: '质量和延迟满足约束，对每个可行静态对照的节省率下界均已达标。',
  STATIC_WINS: '至少一个可行静态方案让动态路由无法达到最低节省要求。',
  QUALITY_OR_LATENCY: '动态路由的质量、关键类别或延迟未达标。',
  QUALITY_UNCERTAIN: '质量或延迟区间跨过门槛，不能排除该静态对照。',
  SAVINGS_UNCERTAIN: '节省率区间跨过门槛。按原定停试规则复核，避免按结果反复追加样本。',
  NO_STATIC_CONTROL: '没有已证实满足质量和延迟要求的静态对照。',
  ZERO_COST_BASELINE: '可行静态方案的成本为零，无法证明正向节省。',
  NO_THRESHOLD: '校准集没有产生可辩护的阈值，动态列仅展示固定回退结果。',
  EVIDENCE_GAP: '存在验收、归属、用量或计价缺口。请按清单补齐同一次执行的凭据。',
  FEW_GROUPS: '独立需求组不足。多次执行同一个案例不会增加独立组数。',
  EXPIRED: '证据已到期，请重新验证后再评估。',
  RETEST_REQUIRED: '目标模型、验收器或其他非报价条件变化，须重新验证。此处仅展示原实验。',
  QUARANTINED: '存在清单外记录。请核对实验分配并在新目录重新导入。',
  CONFLICT: '发现矛盾或重复归属的记录。请核对原始证据后重建本地账本。',
  TOO_FEW_RESAMPLES: '重采样不足以估计联合区间尾部。使用预先登记的更大重复数重做独立验证。',
}
const quality = { pass: '达标', fail: '未达标', uncertain: '待确认' }
const percent = (n) => (Number.isFinite(n) ? (100 * n).toFixed(1) + '%' : '—')
const usd = (n) =>
  Number.isFinite(n)
    ? '$' +
      (n === 0
        ? '0'
        : n < 0.000001
          ? n.toExponential(3)
          : n.toFixed(6).replace(/0+$/, '').replace(/\.$/, ''))
    : '—'
const timing = (n) => (n === null ? '—' : n + ' ms')
const ciText = (bounds, fmt = percent) => (bounds ? bounds.map(fmt).join(' 至 ') : '—')
function table(header, rows) {
  const row = (cells) => '| ' + cells.join(' | ') + ' |'
  return [row(header), row(header.map(() => '---')), ...rows.map(row)].join('\n')
}
const issueList = (audit) => Object.entries(audit.gaps).map(([k, n]) => k + ' × ' + n)
const taskLabels = {
  'add-unit-tests': '补单测',
  'local-fix': '局部修复',
  'cross-file-refactor': '跨文件重构',
}
export function view(r) {
  const { stats, gate, policy, audit } = r
  const example = r.kind === 'fixture'
  const status = example ? '模拟数据' : r.preview ? '复核预览' : '仓库评测'
  const explain = explanations[gate.reason] ?? gate.reason
  const preferred = gate.bestStatic ? labels[gate.bestStatic] : '待核对'
  const heading = verdicts[gate.verdict]
  const rows = Object.entries(stats).map(([k, s]) => ({
    key: k,
    label: labels[k],
    n: s.n,
    ok: s.success,
    raw: s.rawPass,
    pass: percent(s.pass),
    cost: usd(s.costPerSuccess),
    latency: timing(s.p95Ms),
    heavy: percent(s.strongCallRate),
    coverage: s.billed + '/' + s.n,
    state: quality[gate.quality[k]] ?? '待核对',
    delta: percent(r.savings[k]),
    paired:
      Number.isFinite(r.pairedSavingUsd[k]) && r.pairedSavingUsd[k] < 0
        ? '−' + usd(-r.pairedSavingUsd[k])
        : usd(r.pairedSavingUsd[k]),
    range: r.savings[k] === null ? '—' : ciText(r.ci?.bounds['savings.' + k]),
    passRange: ciText(r.ci?.bounds[k + '.pass']),
    latencyRange: ciText(r.ci?.bounds[k + '.latency'], timing),
  }))
  const tasks = Object.keys(r.weights).map((key) => {
    const base = stats.strong.categories[key],
      cheap = stats.light.categories[key]
    const fixed = stats.fixed.categories[key],
      adaptive = stats.adaptive.categories[key]
    const known = r.gate.bestStatic !== null && policy.ready
    return {
      key,
      name: taskLabels[key] ?? key,
      critical: r.weights[key].critical,
      fixed: known ? (policy.byTask[key] === 'light' ? '轻档' : '强档') : '待核对',
      n: fixed?.n ?? 0,
      groups: r.groups[key] ?? 0,
      ok: fixed?.success ?? 0,
      reference: percent(base?.pass),
      cheap: percent(cheap?.pass),
      cost: usd(fixed?.costPerSuccess),
      adaptive: percent(adaptive?.pass),
    }
  })
  const main = rows.find((row) => row.key === gate.bestStatic)
  const gaps = issueList(audit)
  if (audit.quarantined) gaps.push('QUARANTINED × ' + audit.quarantined)
  const notice = example
    ? '所有模型结果、用量与耗时均为模拟数据，不代表真实模型表现。'
    : r.change === 'reprice'
      ? '按新报价复算，历史账单保持原值。旧策略已标为过期。'
      : r.preview
        ? '旧证据已失效，当前结果仅供核对。'
        : '只读建议，未改变 DSH 配置。'
  const footer =
    '成本包含可核对的失败和重试费用。按登记的类别权重计算平均费用与通过率之比。费用不全时不计算每成功任务成本。'
  return { status, heading, explain, preferred, rows, tasks, main, gaps, notice, footer }
}

export function markdown(r) {
  const v = view(r),
    a = r.audit
  const i = r.ci,
    g = r.gates
  const lines = [
    '# ' + r.project + ' 模型性价比报告',
    '**' + v.status + ' · ' + v.heading + '**　' + v.explain,
    v.notice + '评估方式为同一批配对任务的离线选模回放。实际服务效果还需独立试跑。',
    '最佳可行静态方案为 **' +
      v.preferred +
      '**。最低节省要求为 ' +
      percent(g.minSavings) +
      '，质量下限为 ' +
      percent(g.minPass) +
      '，P95 上限为 ' +
      timing(g.maxP95Ms) +
      '。',
    '## 留出集策略对比',
    table(
      ['方案', '通过数 / 分配数', '加权通过率', '每成功任务', 'P95', '强档调用占比', '质量与延迟'],
      v.rows.map((x) => [x.label, x.ok + '/' + x.n, x.pass, x.cost, x.latency, x.heavy, x.state]),
    ),
    v.footer,
    '## 发布依据',
    table(
      ['静态对照', '每项分配平均节省', '每成功任务节省率', '节省率联合区间'],
      v.rows.slice(0, 3).map((x) => [x.label, x.paired, x.delta, x.range]),
    ),
    table(
      ['方案', '通过率区间', 'P95 区间', '原始判通过', '费用完整数'],
      v.rows.map((x) => [x.label, x.passRange, x.latencyRange, x.raw, x.coverage]),
    ),
    i
      ? '按原始需求组配对重采样 ' +
        i.resamples +
        ' 次，以 Bonferroni 校正估计 ' +
        percent(i.confidence) +
        ' 联合区间。绝对质量、相对强档的非劣要求、关键任务和延迟分别判定。'
      : '当前证据不足以给出联合区间。原始判通过数仅供排查，不替代独立验收。',
    '## 按任务查看固定方案',
    table(
      [
        '任务',
        '独立组',
        '候选',
        '固定方案通过',
        '轻档通过率',
        '强档通过率',
        '动态通过率',
        '固定方案成本',
      ],
      v.tasks.map((t) => [
        t.name + (t.critical ? '（关键）' : ''),
        t.groups,
        t.fixed,
        t.ok + '/' + t.n,
        t.cheap,
        t.reference,
        t.adaptive,
        t.cost,
      ]),
    ),
    '类别映射由校准集确定。未知类别回退测试共 ' +
      r.unknown.count +
      ' 项，其中 ' +
      r.unknown.fallback +
      ' 项选择强档基线，不计入节省结论。',
    '## 账本和复核',
    '全量实验分配共 ' +
      a.allocated +
      ' 项，可核对费用 ' +
      a.billed +
      ' 项，合计 ' +
      usd(a.knownUsd) +
      '。上游报出 ' +
      a.reported +
      ' 项，合计 ' +
      usd(a.reportedUsd) +
      '。两个来源不相加。',
    v.gaps.length
      ? '需要核对 ' + v.gaps.join('、') + '。明细见 `findings.json`。'
      : '未发现分配、归属或费用缺口。',
    '## 校准曲线',
    r.policy.curve.length
      ? table(
          ['轻档分数上限', '通过率', '强档调用占比', '每成功任务', '满足校准要求'],
          r.policy.curve.map((x) => [
            x.cutoff,
            percent(x.pass),
            percent(x.strongCallRate),
            usd(x.costPerSuccess),
            x.feasible ? '是' : '否',
          ]),
        )
      : '校准数据不足。',
    '冻结阈值为 ' + (r.policy.threshold ?? '未选定') + '。评分只使用事先登记的文件数和行数。',
    '## 复算',
    '实验 `' + r.experimentId + '` · 清单 `' + r.manifestId + '` · 版本 `' + r.version + '`。',
    '凭据状态 `' +
      r.package.state +
      '`，有效期至 ' +
      r.expiresAt +
      '。报价版本 `' +
      r.package.pricingVersion +
      '`。请在实验目录中运行以下命令，原始数据有冲突时另建目录。',
    '```sh\ndsh-modelops report .' +
      (r.change === 'same' ? '' : ' --current CURRENT_DESIGN.json') +
      '\n```',
    '配置差异见 `policy.diff`，完整区间、模型版本和验收器版本见 `report.json`。策略包只供审阅。',
  ]
  return lines.join('\n\n') + '\n'
}

export function artifacts(r, rows) {
  const delta =
    [
      '--- baseline.json',
      '+++ proposed.json',
      '@@ -1 +1 @@',
      '-' + JSON.stringify({ mode: 'fixed', arm: 'strong' }),
      '+' +
        JSON.stringify({
          mode: 'read-only',
          state: r.package.state,
          static: r.gate.bestStatic,
          byTask: r.policy.byTask,
          threshold: r.policy.threshold,
          baseline: 'strong',
          verdict: r.gate.verdict,
        }),
    ].join('\n') + '\n'
  const findings = rows
    .filter((x) => x.gaps.length || x.outcome !== 'pass')
    .map((x) => ({
      caseId: x.caseId,
      trial: x.trial,
      arm: x.arm,
      runId: x.runId,
      outcome: x.outcome,
      issues: x.gaps,
    }))
  return {
    'report.json': json(r),
    'report.md': markdown(r),
    'report.html': html(r, view(r)),
    'findings.json': json(findings),
    'policy.json': json(r.package),
    'policy.diff': delta,
  }
}
