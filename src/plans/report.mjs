import { esc, reportStyles, responsiveTables } from '../html.mjs'
import { json } from '../util.mjs'

const label = {
  strong: 'A · 强档单独',
  light: 'B · 轻档单独',
  teamStrong: 'C · 强档协作',
  teamLight: 'D · 轻档协作',
  fixed: '按类别选单模型',
  fixedPlan: '按类别选方案',
  incumbent: 'v0.2 路由',
  adaptive: '按需分工',
}
const verdict = { review: '达到人工评审条件', retain: '保留现有方案', insufficient: '证据不足' }
const quality = { pass: '通过', fail: '未通过', uncertain: '待确认' }
const usd = (n) => (n == null ? '—' : '$' + n.toFixed(6))
const pct = (n) => (n == null ? '—' : (n * 100).toFixed(1) + '%')
const interval = (b) => (b ? b.map(pct).join(' 至 ') : '—')
const point = (n) => (n == null ? '—' : (n * 100).toFixed(1) + ' 个百分点')
const fields = (o) =>
  Object.entries(o)
    .map(([k, v]) => k + ' × ' + v)
    .join(' · ') || '无'
const exclusions = {
  COUPLED: '目标耦合',
  UNKNOWN_BOUNDARY: '边界未知',
  WRITABLE_WORKERS: '执行者有写权限',
  SINGLE_PART: '单一目标',
  SHARED_CHECK: '无法独立验收',
  NOT_AUTHORIZED: '未授权',
  UNKNOWN_CATEGORY: '未知类别',
}
const counts = (o) =>
  Object.entries(o)
    .map(([k, v]) => (exclusions[k] ?? k) + ' × ' + v)
    .join(' · ') || '无'
const text = {
  ALL_GATES_PASS: '按需分工通过了质量和延迟门槛，相对每个达标对照的节省率下界均符合要求。',
  STATIC_WINS: '至少一种达标对照使按需分工无法达到最低节省要求。',
  QUALITY_OR_LATENCY: '按需分工未通过质量或延迟门槛。',
  ZERO_COST_BASELINE: '达标对照中存在零成本方案，无法证明进一步节省。',
  QUALITY_UNCERTAIN: '至少一个方案的质量或延迟区间跨过了门槛。',
  SAVINGS_UNCERTAIN: '节省率区间还无法支持结论。',
  EVIDENCE_GAP: '存在不完整的试跑记录，暂停比较节省率。请先核对异常清单。',
  FEW_GROUPS: '独立需求组数量未达到预设下限。',
  FEW_ELIGIBLE_GROUPS: '可分工子集缺少足够的独立需求组。',
  NO_ELIGIBLE_CASES: '当前样例都不满足分工条件。',
  NO_FEASIBLE_RULE: '校准集中没有达标的候选规则。',
  NO_STATIC_CONTROL: '留出集中没有达标的对照。',
  TOO_FEW_RESAMPLES: '重采样次数不足以计算联合区间。',
  EXPIRED: '本次实验已过有效期。',
  CONFLICT: '发现相互冲突的试跑或结算记录。',
  QUARANTINED: '存在未登记的试跑或回执。',
  FUTURE_EVIDENCE: '观察时间晚于报告时间。',
}
function tables(r) {
  const rows = Object.entries(r.stats)
  const { dshVersion, execution, verifierVersion, pricingVersion, expiresAt, routes, tasks } =
    r.provenance
  const pairs = r.eligibleOnly.contrasts
  const best = r.gate.bestStatic
  const coverage = r.holdout
  const rule = r.calibration.rule
  const diff = pairs.teamLightVsTeamStrong.savings
  const solo = pairs.teamLightVsStrong.savings
  const scope = `留出集共 ${coverage.n} 项，${coverage.eligible} 项允许分工，候选规则选中 ${coverage.delegated} 项。C、D 遇到不可拆任务时回退到按类别选定的单模型。`
  const constraints = `通过率至少 ${pct(r.gates.minPass)}，相对 A 最多下降 ${point(r.gates.nonInferiority)}，关键类别最多下降 ${point(r.gates.criticalDrop)}。P95 上限 ${r.gates.maxP95Ms} ms，最低节省率 ${pct(r.gates.minSavings)}。`
  const condition = !r.calibration.ready
    ? '校准证据不足，候选列仅供诊断。'
    : rule
      ? `可分工且规模分数高于 ${rule.cutoff} 时选择 ${label[rule.arm]}，其余使用 v0.2 路由。`
      : '校准时没有选出需要分工的规则，按需分工列沿用 v0.2 路由。'
  const calibrated =
    r.calibration.incumbentSource === 'refit'
      ? 'v0.2 路由用本次校准集重新拟合。'
      : 'v0.2 路由来自预登记规则。'
  const summary = best ? `达标对照中每成功任务成本最低的是 ${label[best]}。` : ''
  const evidence = `全量分配 ${r.audit.allocated} 次，已核对 ${r.audit.complete} 次，已知价目表小计 ${usd(r.audit.knownUsd)}。未登记记录 ${r.audit.quarantined} 条，冲突 ${r.audit.conflicts} 次。`
  const timing =
    '整项耗时包含等待、重试和返工，截至最终验收。分工时费用按会话相加。首次与最终通过率按类别加权，次数列为实际计数。'
  return {
    title:
      r.kind === 'fixture' && r.gate.verdict === 'review' ? '模拟达标' : verdict[r.gate.verdict],
    scope,
    summary,
    condition,
    calibrated,
    evidence,
    reason: text[r.gate.reason] ?? r.gate.reason,
    warning:
      r.kind === 'fixture'
        ? '合成演示 · 费用、用量和结果均为模拟数据，不能据此预测项目收益。'
        : '离线评测 · 结论限于登记的任务、主机配置和价格。',
    sections: [
      {
        title: '整批任务采用哪种策略',
        note: scope + ' ' + condition + ' ' + calibrated,
        headings: [
          '方案',
          '通过项 / 总数',
          '最终通过率',
          '每成功任务成本',
          'P95 (ms)',
          '质量与延迟',
        ],
        rows: rows.map(([k, s]) => [
          label[k],
          s.success + ' / ' + s.n,
          pct(s.pass),
          usd(s.costPerSuccess),
          s.p95Ms ?? '—',
          quality[r.gate.quality[k]] ?? '待核对',
        ]),
        footer:
          constraints + ' 每成功任务成本按价目表估算，计入失败和取消的开销。未验收项保留在分母中。',
      },
      {
        title: '同一批可分工任务，四种方案各花多少',
        note: '只看预先登记的可分工任务。A、B 由单模型完成，C、D 均由强档协调两名只读执行者。',
        headings: ['方案', '通过项 / 总数', '通过率', '平均整项成本', '每成功任务成本', 'P95 (ms)'],
        rows: Object.entries(r.eligibleOnly.stats).map(([k, s]) => [
          label[k],
          s.success + ' / ' + s.n,
          pct(s.pass),
          usd(s.meanSpend),
          usd(s.costPerSuccess),
          s.p95Ms ?? '—',
        ]),
        footer: 'C 的执行者使用强档，D 使用轻档。仅在分工子集内重新归一化类别权重。',
      },
      {
        title: '拆分和替换执行者各有什么影响',
        note: `仅比较相同的 ${coverage.eligible} 项可分工任务。下表是描述性点估计，不能单独用于选择策略。`,
        headings: ['对照', '通过率变化', 'P95 变化 (ms)', '每成功任务节省率'],
        rows: Object.values(pairs).map((p, i) => [
          [
            'C 对 A · 同档分工',
            'D 对 C · 更换执行者',
            'D 对 A · 对比强档单独',
            'D 对 B · 对比轻档单独',
          ][i],
          point(p.passDelta),
          p.p95DeltaMs ?? '—',
          pct(p.savings),
        ]),
        footer:
          diff > 0 && solo != null && solo <= 0
            ? '在这批样例中，换轻档执行者降低了协作成本。与强档单独执行相比，启动分工尚无成本收益。'
            : '负节省率表示成本增加。若通过率下降，需要先检查质量门槛，再判断方案是否可用。',
      },
      {
        title: '按需分工能否超过各项对照',
        note: r.ci
          ? `按任务类别分层，按原始需求组配对重采样 ${r.ci.resamples} 次。联合置信度 ${pct(r.ci.confidence)}，共 ${r.ci.endpoints} 个指标。`
          : '当前证据无法支持节省结论。横线表示未知。',
        headings: ['对照', '候选节省率', '节省率区间', '对照通过率区间'],
        rows: Object.entries(r.comparison).map(([k, v]) => [
          label[k],
          pct(v),
          interval(r.ci?.bounds['savings.' + k]),
          interval(r.ci?.bounds[k + '.pass']),
        ]),
        footer: '只与质量和延迟达标的对照判定节省门槛。区间包含 0 时，节省方向还不确定。',
      },
      {
        title: '哪些角色产生了开销',
        note: '按整批试跑列已知价目表小计。实付金额和订阅消耗由独立回执提供，未提供时保持未知。',
        headings: [
          '方案',
          '独立执行',
          '协调者',
          '执行者合计',
          '实付合计',
          '订阅单位',
          '强档调用占比',
        ],
        rows: rows.map(([k, s]) => [
          label[k],
          ...Object.values(s.roles).map((v) => usd(v.knownUsd)),
          usd(s.paidUsd),
          s.subscriptionUnits ?? '—',
          pct(s.strongCallRate),
        ]),
        footer: '角色费用仅列可核对部分。完整费用未知时请查看缺失记录。',
      },
      {
        title: '一次交付经历了什么',
        note: timing,
        headings: ['方案', '首次通过率', '返工率', '返工次数', '人工介入次数', '人工耗时 (ms)'],
        rows: rows.map(([k, s]) => [
          label[k],
          pct(s.firstPass),
          pct(s.reworkRate),
          s.reworks ?? '—',
          s.interventions ?? '—',
          s.humanMs ?? '—',
        ]),
        footer: '首次通过后再次返工仍归入原分配。每项需求至多贡献一次最终成功。',
      },
      {
        title: '检查样本与分工边界',
        note: `每个适用类别至少需要 ${r.gates.minGroups} 个独立需求组。未知类别另列 ${r.unknown.allocated} 次试跑。`,
        headings: [
          '类别',
          '权重',
          '校准组',
          '留出组',
          '可分工校准组',
          '可分工留出组',
          '按类别选方案',
        ],
        rows: Object.entries(r.calibration.byTask).map(([k, a]) => [
          k + (tasks[k].critical ? ' · 关键' : ''),
          tasks[k].weight,
          ...Object.values(r.groups).map((g) => g[k] ?? 0),
          label[a],
        ]),
        footer: '未分工原因与项数　' + counts(coverage.exclusions),
      },
      {
        title: '本次试跑使用了什么配置',
        note: `DSH ${dshVersion} · 验收器 ${verifierVersion} · 观察期 ${execution.followUpMs} ms · 报价 ${pricingVersion} · 有效期至 ${expiresAt}`,
        headings: ['路线', '模型 / 修订版', '推理档位', '输入', '缓存读', '缓存写', '输出'],
        rows: ['strong', 'light'].map((a) => {
          const r = routes[a]
          return [
            a === 'strong' ? '强档' : '轻档',
            r.provider + ' / ' + r.model + ' / ' + r.revision,
            r.reasoningEffort ?? '默认',
            ...['input', 'cacheRead', 'cacheWrite', 'output'].map(
              (k) => r.prices?.[k + 'UsdPerMTokens'] ?? '—',
            ),
          ]
        }),
        footer:
          '价格单位为美元 / 百万 token。仓库快照、端点指纹、分工模板和验收器摘要见 report.json 的 provenance。',
      },
    ],
  }
}

function html(r, v) {
  const tag =
    r.gate.verdict === 'review' ? 'positive' : r.gate.verdict === 'retain' ? 'neutral' : 'pending'
  const best = r.gate.bestStatic
  const tiles = [
    [
      '可分工覆盖率',
      pct(r.holdout.coverage),
      r.holdout.eligible + ' / ' + r.holdout.n + ' 项留出任务',
    ],
    [
      '相对最低成本达标对照的节省率',
      pct(r.comparison[best]),
      best
        ? label[best] + ' · ' + interval(r.ci.bounds['savings.' + best])
        : '缺少可比较的达标对照',
    ],
    ['全量试跑核对', r.audit.complete + ' / ' + r.audit.allocated, '包含校准、留出和未知类别'],
  ]
  const max = Math.max(...Object.values(r.stats).map((s) => s.costPerSuccess ?? 0))
  const body = v.sections
    .map(({ title, note, headings, rows, footer }, i) => {
      const tr = rows
        .map((row) => {
          const col = i === 0 ? 3 : 4
          const cost = i <= 1 && row[col] !== '—' ? Number(row[col].slice(1)) : null
          const scale =
            i === 0
              ? max
              : Math.max(...Object.values(r.eligibleOnly.stats).map((s) => s.costPerSuccess ?? 0))
          const cells = row
            .map((cell, j) => {
              if (j === col && cost !== null && scale > 0)
                return `<td class="cost">${esc(cell)}<span class="track" aria-hidden="true"><span style="width:${Math.min(100, (100 * cost) / scale).toFixed(2)}%"></span></span></td>`
              return `<td>${esc(cell)}</td>`
            })
            .join('')
          return `<tr${row[0] === label.adaptive ? ' class="focused"' : ''}>${cells}</tr>`
        })
        .join('')
      return `<section class="panel"><h2>${esc(title)}</h2><p>${esc(note)}</p>
<div class="scroll"><table aria-label="${esc(title)}"><thead><tr>${headings.map((h) => '<th>' + esc(h) + '</th>').join('')}</tr></thead><tbody>${tr}</tbody></table></div>
<aside>${esc(footer)}</aside></section>`
    })
    .join('\n')
  return responsiveTables(`<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>DSH ModelOps · ${esc(r.experimentId)} · 执行方案评测</title>
${reportStyles}
<style>section p,aside,small{overflow-wrap:anywhere}.scroll{margin-top:15px}h2{margin-bottom:6px}td{max-width:265px;white-space:normal;overflow-wrap:anywhere}
@media screen and (max-width:740px){.metrics .num{float:none;max-width:none;text-align:left;margin:0}td:first-child{max-width:none}}</style>
</head><body><header><nav><strong class="brand"><span class="symbol" aria-hidden="true"><i></i><i></i><i></i></span>DSH ModelOps</strong><span>执行方案评测 · v0.3</span></nav></header>
<main><section class="hero"><small>${esc(v.warning)}</small><div class="flex"><h1>什么时候值得分工？</h1><span class="pill ${tag}">${esc(v.title)}</span></div>
<p>${esc(v.reason)} ${esc(v.summary)}</p>
${r.reasons.length ? '<aside>' + esc(r.reasons.join(' · ') + '　' + fields(r.audit.gaps)) + ' <a href="findings.json">核对异常</a></aside>' : ''}</section>
<div class="metrics">${tiles.map(([k, n, t]) => `<div><small>${esc(k)}</small><strong class="num">${esc(n)}</strong><small>${esc(t)}</small></div>`).join('')}</div>
${body}
<section class="panel"><h2>复核依据</h2><p>${esc(v.evidence)}</p>
<a href="findings.json">异常清单</a>　<a href="decisions.json">逐项选择</a>　<a href="report.json">完整指标</a>　<a href="report.md">Markdown</a></section>
<footer>${esc(r.experimentId)} · ${esc(r.manifestId)}<br>只读实验。不会启用 Auto、调用模型或修改 DSH 配置。</footer>
</main></body></html>
`)
}

function markdown(r, v) {
  const line = (values) => '| ' + values.join(' | ') + ' |'
  return [
    '# DSH ModelOps · ' + v.title,
    v.warning,
    v.reason + ' ' + v.summary,
    v.evidence,
    '核对结果　' + r.gate.reason + '　' + fields(r.audit.gaps),
    ...v.sections.flatMap(({ title, note, headings, rows, footer }) => [
      '## ' + title,
      note,
      [line(headings), line(headings.map(() => '---')), ...rows.map(line)].join('\n'),
      footer,
    ]),
    '只读实验。不会启用 Auto、调用模型或修改 DSH 配置。',
    '清单 ' + r.manifestId,
    '',
  ].join('\n\n')
}

export function planArtifacts(report, rows) {
  const v = tables(report)
  const findings = rows
    .filter((r) => r.gaps.length || r.outcome !== 'pass')
    .map(({ caseId, trial, arm, runId, gaps, outcome }) => ({
      caseId,
      trial,
      arm,
      runId,
      gaps,
      outcome,
    }))
  return {
    'report.json': json(report),
    'report.md': markdown(report, v),
    'report.html': html(report, v),
    'findings.json': json({ reasons: report.reasons, audit: report.audit, findings }),
    'decisions.json': json(report.choices),
  }
}
