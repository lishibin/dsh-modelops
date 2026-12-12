import { reconcile } from './importer.mjs'
import { validateDesign, arms, verifyPlan } from './plan.mjs'
import { calibrate, choices, gateCandidate } from './policy.mjs'
import { intervals, measure, groupCounts, pairRows, savings } from './statistics.mjs'
import { costUsd } from './usage.mjs'
import { fingerprint } from './util.mjs'

function difference(original, candidate) {
  if (!candidate) return 'same'
  validateDesign(candidate)
  if (fingerprint(original) === fingerprint(candidate)) return 'same'
  const mask = (d) => {
    const copy = structuredClone(d)
    delete copy.pricingVersion
    for (const a of arms) delete copy.routes[a].prices
    return copy
  }
  return fingerprint(mask(original)) === fingerprint(mask(candidate)) ? 'reprice' : 'retest'
}

function coverage(rows) {
  const gaps = {},
    outcomes = {}
  let billed = 0,
    knownUsd = 0,
    reported = 0,
    reportedUsd = 0
  for (const row of rows) {
    for (const reason of row.gaps) gaps[reason] = (gaps[reason] ?? 0) + 1
    outcomes[row.outcome] = (outcomes[row.outcome] ?? 0) + 1
    if (row.costUsd !== null) {
      billed++
      knownUsd += row.costUsd
    }
    if (row.reportedCostUsd !== null) {
      reported++
      reportedUsd += row.reportedCostUsd
    }
  }
  return { allocated: rows.length, billed, knownUsd, reported, reportedUsd, gaps, outcomes }
}

export function analyze(input, batches, { current, now = Date.now() } = {}) {
  const plan = verifyPlan(input)
  const d = plan.design
  const { rows, quarantined, conflicts } = reconcile(plan, batches)
  const history = coverage(rows)
  const change = difference(d, current)
  const expired = Date.parse(d.expiresAt) <= now
  const stale = change !== 'same' || expired
  const effective =
    change === 'reprice'
      ? rows.map((row) => {
          const repriced =
            row.costUsd === null ? null : costUsd(row.usage, current.routes[row.arm].prices)
          return {
            ...row,
            costUsd: repriced,
            gaps: repriced === null && row.costUsd !== null ? [...row.gaps, 'REPRICE_FAILED'] : row.gaps,
          }
        })
      : rows
  const pairs = pairRows(plan, effective)
  const calibration = pairs.filter((p) => p.c.split === 'calibration')
  const holdout = pairs.filter((p) => p.c.split === 'holdout')
  const unknown = pairs.filter((p) => p.c.split === 'unknown')
  const originalCalibration =
    change === 'reprice' ? pairRows(plan, rows).filter((p) => p.c.split === 'calibration') : calibration
  const calibrationResult = calibrate(originalCalibration, d)
  const policy = { ...calibrationResult, manifestId: plan.manifestId, baseline: 'strong' }
  const decisions = choices(policy)
  const stats = measure(holdout, decisions, d.tasks)
  const groups = groupCounts(holdout)
  const quality = coverage(effective)
  const reasons = []
  if (expired) reasons.push('EXPIRED')
  if (change === 'retest') reasons.push('RETEST_REQUIRED')
  if (quarantined) reasons.push('QUARANTINED')
  if (conflicts) reasons.push('CONFLICT')
  if (Object.keys(quality.gaps).length) reasons.push('EVIDENCE_GAP')
  if (
    Object.keys(d.tasks).some(
      (k) => !(groups[k] >= d.gates.minGroups) || !(policy.groups[k] >= d.gates.minGroups),
    )
  )
    reasons.push('FEW_GROUPS')
  if (calibrationResult.threshold === null) reasons.push('NO_THRESHOLD')
  const empty = () => ({ verdict: 'insufficient', reason: reasons[0], bestStatic: null, quality: {} })
  let ci = null,
    gate = empty()
  // Independent quality evidence remains actionable when only cost is incomplete.
  // Never publish or claim savings in that case, even when the quality gate passes.
  const costGaps = new Set([
    'PRICE_SNAPSHOT',
    'COST_CONFLICT',
    'COST_MISSING_OR_INCONSISTENT',
    'COST_UNATTESTED',
    'PRICE_MISSING',
    'TOKEN_TOTAL_MISMATCH',
    'MISSING_USAGE',
    'REPRICE_FAILED',
  ])
  const qualityOnly =
    reasons.length === 1 &&
    reasons[0] === 'EVIDENCE_GAP' &&
    Object.keys(quality.gaps).every((k) => costGaps.has(k))
  if (!reasons.length || qualityOnly) {
    ci = intervals(holdout, decisions, d)
    if (ci.tailDraws < 1) {
      reasons.push('TOO_FEW_RESAMPLES')
      gate = empty()
    } else {
      const assessed = gateCandidate(d, ci, stats)
      if (!qualityOnly) gate = assessed
      else {
        for (const key of Object.keys(ci.bounds)) if (key.startsWith('savings.')) ci.bounds[key] = null
        gate = { ...empty(), quality: assessed.quality }
        if (assessed.quality.adaptive === 'fail') {
          gate.verdict = 'retain'
          gate.reason = 'QUALITY_OR_LATENCY'
        }
      }
    }
  }
  const audit = { ...quality, quarantined, conflicts }
  const display = {}
  const pairedSavingUsd = {}
  for (const a of ['strong', 'light', 'fixed']) {
    display[a] = reasons.length || gate.quality[a] !== 'pass' ? null : savings(stats.adaptive, stats[a])
    pairedSavingUsd[a] =
      reasons.length ||
      gate.quality[a] !== 'pass' ||
      stats[a].meanSpend === null ||
      stats.adaptive.meanSpend === null
        ? null
        : stats[a].meanSpend - stats.adaptive.meanSpend
  }
  const preview = d.kind === 'fixture' || stale
  const ready = !preview && gate.verdict === 'publishable'
  const routes = change === 'reprice' ? current.routes : d.routes
  const inputs = [...new Set(batches.map(fingerprint))].sort()
  const version = fingerprint({
    plan: plan.manifestId,
    inputs,
    current: current ?? d,
    expired,
    algorithm: 'paired-v1.1',
  })
  return {
    schema: 1,
    project: d.project,
    experimentId: d.experimentId,
    manifestId: plan.manifestId,
    registeredAt: plan.registeredAt,
    version,
    kind: d.kind,
    expiresAt: d.expiresAt,
    change,
    expired,
    preview,
    stats,
    ci,
    gate,
    groups,
    reasons,
    audit,
    history,
    savings: display,
    pairedSavingUsd,
    gates: d.gates,
    weights: d.tasks,
    policy,
    unknown: {
      count: unknown.length,
      fallback: unknown.filter((p) => decisions.adaptive(p.c) === 'strong').length,
    },
    package: {
      version,
      manifestId: plan.manifestId,
      state: stale ? 'STALE' : ready ? 'VALIDATED' : 'DRAFT',
      activatable: false,
      mode: 'read-only',
      project: d.project,
      snapshot: d.snapshot,
      dshVersion: d.dshVersion,
      evalVersion: d.evalVersion,
      verifierVersion: d.verifierVersion,
      expiresAt: d.expiresAt,
      pricingVersion: change === 'reprice' ? current.pricingVersion : d.pricingVersion,
      routes,
      baseline: 'strong',
      staticRecommendation: gate.bestStatic,
      fixedByTask: policy.byTask,
      featureVersion: d.featureVersion,
      threshold: policy.threshold,
      verdict: gate.verdict,
      preview,
      reason: gate.reason,
    },
  }
}
