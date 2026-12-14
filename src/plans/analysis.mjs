import { gateCandidate } from '../policy.mjs'
import { groupCounts, intervals, measure, pairRows, risk, savings } from '../statistics.mjs'
import { check, count, fingerprint } from '../util.mjs'
import { eligible, exclusion, planArms, verifyExecutionPlan } from './design.mjs'
import { reconcileExecution } from './evidence.mjs'
import { calibratePlans, planChoices, planReason } from './selection.mjs'

function distribution(keys) {
  const counts = new Map()
  for (const key of keys) counts.set(key, (counts.get(key) ?? 0) + 1)
  return Object.fromEntries([...counts].sort(([a], [b]) => a.localeCompare(b, 'en')))
}

function audit(rows) {
  const sum = (k) =>
    rows.length && rows.every((r) => r[k] !== null) ? rows.reduce((s, r) => s + r[k], 0) : null
  return {
    allocated: rows.length,
    complete: rows.filter((r) => !r.gaps.length).length,
    outcomes: distribution(rows.map((r) => r.outcome)),
    gaps: distribution(rows.flatMap((r) => r.gaps)),
    knownUsd: sum('knownUsd') ?? 0,
    paidUsd: sum('reportedCostUsd'),
    paidRows: rows.filter((r) => r.reportedCostUsd !== null).length,
    subscriptionUnits: sum('subscriptionUnits'),
    subscriptionRows: rows.filter((r) => r.subscriptionUnits !== null).length,
  }
}

function describe(pairs, decisions, tasks) {
  const stats = measure(pairs, decisions, tasks)
  for (const [name, pick] of Object.entries(decisions)) {
    const rows = pairs.map((p) => p[pick(p.c)])
    const s = stats[name]
    const all = rows.length && rows.every((r) => r.gaps.length === 0)
    const total = (key) =>
      all && rows.every((r) => r[key] != null) ? rows.reduce((n, r) => n + r[key], 0) : null
    const weight = Object.keys(s.categories).reduce((n, k) => n + tasks[k].weight, 0)
    const rate = (fn) =>
      all
        ? pairs.reduce(
            (n, p, i) =>
              n +
              (Number(fn(rows[i])) * tasks[p.c.task].weight) / (s.categories[p.c.task].n * weight),
            0,
          )
        : null
    const roleTotals = Object.fromEntries(
      ['solo', 'coordinator', 'worker'].map((k) => [k, { sessions: 0, calls: 0, knownUsd: 0 }]),
    )
    for (const r of rows)
      for (const item of r.sessions) {
        const bucket = roleTotals[item.role]
        bucket.sessions++
        bucket.calls += item.attempts.length
        if (!r.gaps.includes('REUSED_IDENTITY')) bucket.knownUsd += item.costUsd ?? 0
      }
    Object.assign(s, {
      allocations: distribution(rows.map((r) => r.arm)),
      roles: roleTotals,
      knownUsd: rows.reduce((n, r) => n + r.knownUsd, 0),
      uncertain: rows.filter((r) => r.outcome === 'unknown').length,
      firstPass: rate((r) => r.firstPass),
      reworkRate: rate((r) => r.reworks > 0),
      reworks: total('reworks'),
      interventions: total('interventions'),
      humanMs: total('humanMs'),
      subscriptionUnits: total('subscriptionUnits'),
      paidUsd: total('reportedCostUsd'),
    })
  }
  return stats
}

function compare(sample, decisions, d, allow) {
  const stats = describe(
    sample,
    Object.fromEntries(planArms.map((a) => [a, decisions[a]])),
    d.tasks,
  )
  const contrasts = {}
  for (const [candidate, reference] of [
    ['teamStrong', 'strong'],
    ['teamLight', 'teamStrong'],
    ['teamLight', 'strong'],
    ['teamLight', 'light'],
  ]) {
    const a = stats[candidate],
      b = stats[reference]
    contrasts[candidate + 'Vs' + reference[0].toUpperCase() + reference.slice(1)] = {
      candidate,
      reference,
      passDelta: sample.length && !a.uncertain && !b.uncertain ? a.pass - b.pass : null,
      p95DeltaMs: a.p95Ms !== null && b.p95Ms !== null ? a.p95Ms - b.p95Ms : null,
      savings: allow ? savings(a, b) : null,
    }
  }
  return { n: sample.length, groups: groupCounts(sample), stats, contrasts }
}

export function analyzePlans(value, batches, { now = Date.now() } = {}) {
  check(count(now), 'Invalid analysis time')
  const manifest = verifyExecutionPlan(value)
  const { design: d, manifestId } = manifest
  const { rows, quarantined, conflicts } = reconcileExecution(manifest, batches)
  const pairs = pairRows(manifest, rows)
  const calibration = pairs.filter((p) => p.c.split === 'calibration')
  const holdout = pairs.filter((p) => p.c.split === 'holdout')
  const unknown = pairs.filter((p) => p.c.split === 'unknown')
  const canSplit = (p) => eligible(p.c)
  const matched = holdout.filter(canSplit)
  const groups = {
    calibration: groupCounts(calibration),
    holdout: groupCounts(holdout),
    eligibleCalibration: groupCounts(calibration.filter(canSplit)),
    eligibleHoldout: groupCounts(matched),
  }
  const policy = calibratePlans(calibration, d)
  const decisions = planChoices(policy)
  const stats = describe(holdout, decisions, d.tasks)
  const coverage = audit(rows)
  const reasons = []
  if (now >= Date.parse(d.expiresAt)) reasons.push('EXPIRED')
  if (rows.some((r) => r.observedUntil > now)) reasons.push('FUTURE_EVIDENCE')
  if (quarantined) reasons.push('QUARANTINED')
  if (conflicts) reasons.push('CONFLICT')
  if (Object.keys(coverage.gaps).length) reasons.push('EVIDENCE_GAP')
  const enough = (tasks, a, b) =>
    tasks.every((k) => a[k] >= d.gates.minGroups && b[k] >= d.gates.minGroups)
  if (!enough(Object.keys(d.tasks), groups.calibration, groups.holdout)) reasons.push('FEW_GROUPS')
  const eligibleTasks = Object.keys({ ...groups.eligibleCalibration, ...groups.eligibleHoldout })
  if (!eligibleTasks.length) reasons.push('NO_ELIGIBLE_CASES')
  else if (!enough(eligibleTasks, groups.eligibleCalibration, groups.eligibleHoldout))
    reasons.push('FEW_ELIGIBLE_GROUPS')
  if (policy.ready && !policy.curve.some((x) => x.feasible)) reasons.push('NO_FEASIBLE_RULE')
  let ci = null
  if (!reasons.length) {
    ci = intervals(holdout, decisions, d)
    if (ci.tailDraws < 1) {
      reasons.push('TOO_FEW_RESAMPLES')
      ci = null
    }
  }
  const gate = ci
    ? gateCandidate(d, ci, stats)
    : { verdict: 'insufficient', reason: reasons[0], quality: {}, bestStatic: null }
  if (gate.verdict === 'publishable') gate.verdict = 'review'
  const comparison = Object.fromEntries(
    Object.keys(stats)
      .filter((k) => k !== 'adaptive')
      .map((k) => [k, ci ? savings(stats.adaptive, stats[k]) : null]),
  )
  const choices = holdout.map((p) => ({
    caseId: p.c.id,
    trial: p.trial,
    group: p.c.group,
    task: p.c.task,
    excluded: exclusion(p.c),
    score: risk(p.c),
    cutoff: policy.rule?.cutoff ?? null,
    reason: planReason(policy, p.c),
    arms: Object.fromEntries(Object.entries(decisions).map(([name, pick]) => [name, pick(p.c)])),
  }))
  const report = {
    schema: 2,
    manifestId,
    kind: d.kind,
    experimentId: d.experimentId,
    activatable: false,
    provenance: {
      project: d.project,
      snapshot: d.snapshot,
      registeredAt: manifest.registeredAt,
      expiresAt: d.expiresAt,
      dshVersion: d.dshVersion,
      evalVersion: d.evalVersion,
      featureVersion: d.featureVersion,
      execution: d.execution,
      benchmark: d.benchmark,
      verifierVersion: d.verifierVersion,
      pricingVersion: d.pricingVersion,
      routes: d.routes,
      tasks: d.tasks,
      seed: d.seed,
      repeats: d.repeats,
    },
    gates: d.gates,
    gate,
    reasons,
    audit: { ...coverage, quarantined, conflicts },
    groups,
    holdout: {
      n: holdout.length,
      eligible: matched.length,
      delegated: choices.filter((v) => v.reason === 'DELEGATE').length,
      coverage: holdout.length ? matched.length / holdout.length : null,
      exclusions: distribution(choices.map((v) => v.excluded).filter(Boolean)),
    },
    unknown: audit(unknown.flatMap((p) => [p.strong, p.light])),
    calibration: policy,
    stats,
    comparison,
    ci,
    eligibleOnly: compare(matched, decisions, d, Boolean(ci)),
    choices,
    evidenceDigest: fingerprint(rows),
  }
  return { ...report, version: fingerprint(report) }
}
