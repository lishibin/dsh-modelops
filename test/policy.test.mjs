import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build, refresh, report } from '../scripts/testdata.mjs'
import { choices, gateCandidate } from '../src/policy.mjs'
import { risk, groupCounts, summarize } from '../src/statistics.mjs'
import { fixtureTasks, selfCheck } from '../examples/invoice/checks.mjs'

test('verifier rejects broken and unchanged variants in all three tasks', () => {
  for (const task of fixtureTasks)
    assert.deepEqual(selfCheck(task), { positive: true, negative: false, noop: false })
})
test('paired replays beat both feasible controls and do not activate automatically', () => {
  const s = build(),
    r = report(s)
  assert.equal(r.gate.verdict, 'publishable')
  assert.equal(r.gate.bestStatic, 'fixed')
  assert.equal(r.stats.fixed.costPerSuccess.toFixed(3), '0.070')
  assert.equal(r.stats.adaptive.costPerSuccess.toFixed(3), '0.055')
  assert.equal(r.stats.light.pass, 0.5)
  assert.equal(r.stats.light.costPerSuccess.toFixed(3), '0.020')
  assert.equal(r.stats.adaptive.strongCallRate, 0.5)
  assert.equal(r.pairedSavingUsd.fixed.toFixed(3), '0.015')
  assert.equal(r.package.activatable, false)
  assert.equal(r.package.state, 'DRAFT')
  assert.equal(r.policy.byTask['cross-file-refactor'], 'strong')
  assert.deepEqual(report(s), r)
})
test('a single model can veto an apparent win over the fixed mapping', () => {
  const d = build().m.design
  const cost = { strong: 0.18, light: 0.5, fixed: 0.3, adaptive: 0.24 }
  const stats = {},
    bounds = {}
  for (const [k, value] of Object.entries(cost)) {
    stats[k] = { costPerSuccess: value }
    bounds[k + '.pass'] = [0.98, 1]
    bounds[k + '.latency'] = [100, 200]
    bounds[k + '.quality'] = [0, 0]
    bounds[k + '.critical.cross-file-refactor'] = [0, 0]
    const save = 1 - cost.adaptive / value
    bounds['savings.' + k] = [save, save]
  }
  const gate = gateCandidate(d, { bounds }, stats)
  assert.equal(gate.bestStatic, 'strong')
  assert.equal(gate.verdict, 'retain')
  assert.equal(gate.reason, 'STATIC_WINS')
  stats.strong.costPerSuccess = 0
  assert.equal(gateCandidate(d, { bounds }, stats).reason, 'ZERO_COST_BASELINE')
})
test('uncertain quality cannot be used to exclude a cheap alternative', () => {
  const s = build(),
    r = report(s)
  r.ci.bounds['light.pass'] = [0.91, 0.97]
  r.ci.bounds['light.quality'] = [-0.04, 0.01]
  r.ci.bounds['light.critical.cross-file-refactor'] = [-0.01, 0]
  assert.equal(gateCandidate(s.m.design, r.ci, r.stats).verdict, 'insufficient')
  r.ci.bounds['adaptive.critical.cross-file-refactor'] = [-0.2, -0.1]
  assert.equal(gateCandidate(s.m.design, r.ci, r.stats).reason, 'QUALITY_OR_LATENCY')
})
test('single light, missing evidence and wide savings intervals are distinct verdicts', () => {
  const retain = report(build('retain'))
  assert.equal(retain.gate.bestStatic, 'light')
  assert.equal(retain.gate.verdict, 'retain')
  const missing = report(build('insufficient'))
  assert.equal(missing.audit.gaps.MISSING, 1)
  assert.equal(missing.gate.verdict, 'insufficient')
  const borderline = report(build('borderline', 12))
  const [lo, hi] = borderline.ci.bounds['savings.fixed']
  assert(lo < borderline.gates.minSavings && hi > borderline.gates.minSavings)
  assert.equal(borderline.gate.reason, 'SAVINGS_UNCERTAIN')
})
test('holdout outcomes cannot change learned labels or threshold', () => {
  const s = build()
  const policy = report(s).policy
  for (const t of s.light.run.cases.filter((c) => c.caseId.startsWith('h-unit'))) {
    t.grade.taskSuccess = false
    s.light.proof.trials.find((e) => e.caseId === t.caseId).passed = false
  }
  const r = report(refresh(s))
  assert.deepEqual(r.policy, policy)
  assert.equal(r.gate.verdict, 'retain')
  assert.equal(r.gate.reason, 'QUALITY_OR_LATENCY')
  const unknown = { task: 'new-category', files: 1, lines: 1 }
  assert(risk(unknown) <= policy.threshold)
  assert.equal(choices(policy).adaptive(unknown), 'strong')
})
test('independent groups, not repetitions, set the sample-size floor', () => {
  const s = build('publishable', 5)
  assert(report(s).reasons.includes('FEW_GROUPS'))
  const c = s.m.design.cases[0]
  assert.equal(groupCounts(Array.from({ length: 80 }, () => ({ c })))[c.task], 1)
})
test('category-weighted ratio charges failures, zero passes undefined, weighted p95', () => {
  const list = [
    ['x', 1, 0.2, 20],
    ['x', 0, 0.6, 30],
    ['y', 1, 0.1, 10],
  ].map(([task, ok, costUsd, wallMs]) => ({
    c: { task },
    strong: { outcome: ok ? 'pass' : 'fail', costUsd, wallMs, attempts: 1, reportedCostUsd: costUsd },
  }))
  const stats = summarize(list, () => 'strong', { x: { weight: 1 }, y: { weight: 3 } })
  assert.equal(stats.pass, 0.875)
  assert(Math.abs(stats.costPerSuccess - 0.2) < 1e-10)
  assert.equal(stats.p95Ms, 30)
  assert.equal(summarize([list[1]], () => 'strong', {}).costPerSuccess, null)
})
test('fresh review uses a separate pricing snapshot; model drift or expiry requires a new review', () => {
  const s = build(),
    base = report(s)
  const current = structuredClone(s.m.design)
  current.pricingVersion = 'price-change'
  current.routes.strong.prices.outputUsdPerMTokens = 40
  const updated = report(s, { current })
  assert.equal(updated.change, 'reprice')
  assert.equal(updated.package.state, 'STALE')
  assert.deepEqual(updated.policy, base.policy)
  assert.deepEqual(updated.history, base.history)
  assert(updated.stats.strong.costPerSuccess > base.stats.strong.costPerSuccess)
  current.routes.strong.backend = 'other'
  assert.equal(report(s, { current }).gate.reason, 'RETEST_REQUIRED')
  assert.equal(report(s, { now: Date.parse(s.m.design.expiresAt) }).gate.reason, 'EXPIRED')
  assert.deepEqual(report(s), base)
})
test('the advisory policy is never marked as deployed, even when validation succeeds', () => {
  const s = build()
  s.m.design.kind = 'repository'
  const now = Date.now()
  s.light.run.createdAt = now + 1000
  s.strong.run.createdAt = now + 1000
  const r = report(refresh(s))
  assert.equal(r.package.state, 'VALIDATED')
  assert.equal(r.package.activatable, false)
  assert.equal(r.package.mode, 'read-only')
})

test('historical results cannot be retroactively promoted as a pre-registered study', () => {
  const s = build()
  s.m.design.kind = 'repository'
  s.light.run.createdAt = 10
  s.strong.run.createdAt = 12
  const r = report(refresh(s))
  assert.equal(r.audit.gaps.UNREGISTERED_BATCH, r.audit.allocated)
  assert.equal(r.gate.verdict, 'insufficient')
  assert.equal(r.package.state, 'DRAFT')
})

test('a clear quality regression vetoes even when the holdout price is missing', () => {
  const s = build()
  const rows = s.light.run.cases.filter((t) => t.caseId.startsWith('h-unit'))
  rows[0].metrics.costUsd = null
  const unknown = report(refresh(s))
  assert.equal(unknown.gate.verdict, 'insufficient')
  assert.equal(unknown.savings.fixed, null)
  for (const t of rows) {
    t.grade.taskSuccess = false
    s.light.proof.trials.find((e) => e.caseId === t.caseId).passed = false
  }
  const r = report(refresh(s))
  assert.equal(r.gate.verdict, 'retain')
  assert.equal(r.gate.reason, 'QUALITY_OR_LATENCY')
  assert.equal(r.audit.gaps.COST_MISSING_OR_INCONSISTENT, 1)
  assert.equal(r.pairedSavingUsd.strong, null)
})
