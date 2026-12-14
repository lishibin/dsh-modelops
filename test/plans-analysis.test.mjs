import { test } from 'node:test'
import assert from 'node:assert/strict'
import { analyzePlans, importExecutionBatch, reconcileExecution, selectArm } from '../src/index.mjs'
import { fixtureForDesign, planDesign } from '../src/plans/demo.mjs'
import { hash, fingerprint } from '../src/util.mjs'
import { planArtifacts } from '../src/plans/report.mjs'

function study({ scenario = 'publishable', groups = 2, edit = () => {} } = {}) {
  const design = planDesign(scenario, groups)
  design.gates.minGroups = 2
  design.gates.resamples = 800
  edit(design)
  const f = fixtureForDesign(design, scenario)
  const byId = new Map(design.cases.map((c) => [c.id, c]))
  const index = (fn) => f.manifest.allocations.findIndex((a) => fn(byId.get(a.caseId), a))
  const batch = () => {
    f.proof.runDigest = fingerprint(f.run)
    return importExecutionBatch(f.manifest, f.run, f.proof)
  }
  const report = () => analyzePlans(f.manifest, [batch()])
  return { ...f, index, batch, report }
}

test('all strategies use identical complete denominators, matched subset isolates role effects', () => {
  const f = study()
  const r = f.report()
  assert.equal(r.activatable, false)
  assert.equal(r.gate.verdict, 'review')
  assert.equal(r.gate.bestStatic, 'teamLight')
  assert.equal(r.gate.quality.light, 'fail')
  assert(r.ci.tailDraws >= 1 && r.ci.endpoints === 37)
  assert.equal(r.ci.bounds['savings.teamLight'][0] > 0.1, true)
  assert.equal(r.calibration.incumbentSource, 'refit')
  assert.deepEqual(r.calibration.rule, { arm: 'teamLight', cutoff: 7 })
  assert.equal(r.holdout.n, 12)
  assert.equal(r.holdout.eligible, 8)
  assert.equal(r.holdout.delegated, 4)
  assert(
    r.choices.every(
      (c) => c.cutoff === 7 && (c.reason === 'DELEGATE') === (c.arms.adaptive === 'teamLight'),
    ),
  )
  assert(r.choices.filter((c) => c.score <= 7).every((c) => c.reason === 'AT_OR_BELOW_CUTOFF'))
  assert(r.choices.filter((c) => c.excluded).every((c) => c.reason === 'COUPLED'))
  assert.equal(r.holdout.coverage, 2 / 3)
  assert.deepEqual(r.holdout.exclusions, { COUPLED: 4 })
  assert(Object.values(r.stats).every((s) => s.n === 12))
  assert(Object.values(r.eligibleOnly.stats).every((s) => s.n === 8))
  assert.deepEqual(r.stats.teamLight.allocations, { strong: 4, teamLight: 8 })
  assert.deepEqual(r.stats.adaptive.allocations, { light: 4, strong: 4, teamLight: 4 })
  assert.equal(r.stats.adaptive.roles.worker.sessions, 8)
  assert.equal(r.stats.adaptive.roles.coordinator.calls, 8)
  assert.equal(r.stats.adaptive.roles.solo.calls, 8)
  assert.equal(r.stats.adaptive.strongCallRate, 0.5)
  const amounts = Object.values(r.stats.adaptive.roles).reduce((n, r) => n + r.knownUsd, 0)
  assert(Math.abs(amounts - r.stats.adaptive.knownUsd) < 1e-12)
  assert.equal(r.stats.adaptive.paidUsd, null)
  assert.equal(r.stats.adaptive.subscriptionUnits, null)
  assert.equal(r.stats.adaptive.humanMs, null)
  assert(r.eligibleOnly.contrasts.teamStrongVsStrong.savings < 0)
  assert(r.eligibleOnly.contrasts.teamLightVsTeamStrong.savings > 0)
  assert(r.eligibleOnly.contrasts.teamLightVsStrong.savings > 0)
  assert.deepEqual(r, f.report())
})

test('an out-of-order set of partial exports reproduces the unsplit report exactly', () => {
  const f = study()
  const batches = []
  for (let i = 0; i < f.run.trials.length; i += 11) {
    const run = { ...f.run, trials: f.run.trials.slice(i, i + 11) }
    const proof = {
      ...f.proof,
      trials: f.proof.trials.slice(i, i + 11),
      runDigest: fingerprint(run),
    }
    batches.push(importExecutionBatch(f.manifest, run, proof))
  }
  assert.equal(analyzePlans(f.manifest, batches.slice(1)).gate.verdict, 'insufficient')
  assert.deepEqual(analyzePlans(f.manifest, batches.reverse()), f.report())
})

test('zero price and missing success do not yield an infinite or invented saving', () => {
  const free = study({
    edit: (d) => {
      for (const k of Object.keys(d.routes.strong.prices)) d.routes.strong.prices[k] = 0
    },
  }).report()
  assert.equal(free.gate.reason, 'ZERO_COST_BASELINE')
  assert.equal(free.comparison.strong, null)
  assert.equal(free.stats.strong.costPerSuccess, 0)
  const failed = study()
  for (const p of failed.proof.trials) p.rounds[0].outcome = 'fail'
  const r = failed.report()
  assert.equal(r.gate.reason, 'NO_FEASIBLE_RULE')
  assert.equal(r.stats.strong.costPerSuccess, null)
  assert.equal(r.stats.strong.pass, 0)
  assert.equal(r.comparison.strong, null)
})

test('a positive point saving below the required confidence margin is insufficient', () => {
  const ref = study().report()
  const saving = ref.comparison.teamLight
  const lo = ref.ci.bounds['savings.teamLight'][0]
  assert(saving > lo)
  const r = study({
    edit: (d) => {
      d.gates.minSavings = (saving + lo) / 2
    },
  }).report()
  assert(r.comparison.teamLight > r.gates.minSavings)
  assert.equal(r.gate.reason, 'SAVINGS_UNCERTAIN')
  assert.equal(r.gate.verdict, 'insufficient')
})

test('holdout outcomes do not train the rule or its fallback, and critical regression vetoes it', () => {
  const f = study()
  const before = f.report()
  const i = f.index(
    (c, a) =>
      c.split === 'holdout' && c.task === 'local-fix' && c.lines === 320 && a.arm === 'teamLight',
  )
  f.proof.trials[i].rounds[0].outcome = 'fail'
  const after = f.report()
  assert.deepEqual(after.calibration, before.calibration)
  assert.deepEqual(after.choices, before.choices)
  assert.notEqual(after.gate.verdict, 'review')
  assert.equal(after.stats.adaptive.success, 11)
  assert(Math.abs(after.stats.adaptive.pass - 8 / 9) < 1e-12)
  assert(
    Math.abs(after.stats.adaptive.costPerSuccess - before.stats.adaptive.meanSpend / (8 / 9)) <
      1e-12,
  )
  assert.notEqual(before.version, after.version)
  for (const [i, a] of f.manifest.allocations.entries())
    if (a.arm === 'teamLight') f.proof.trials[i].rounds[0].outcome = 'fail'
  assert.notEqual(f.report().calibration.rule?.arm, 'teamLight')
})

test('registered strategy replays the v0.2 selection routine with no tuning on the holdout', () => {
  for (const strategy of ['calibrated-pair', 'fixed-by-task', 'strong', 'light']) {
    const f = study({
      edit: (d) => {
        d.incumbent = {
          reportVersion: hash('v2-study'),
          strategy,
          threshold: 12,
          fixedVerified: true,
          fixedByTask: { 'add-unit-tests': 'strong', 'local-fix': 'light' },
        }
      },
    })
    const r = f.report()
    assert.equal(r.calibration.incumbentSource, 'registered')
    for (const choice of r.choices) {
      const c = f.manifest.design.cases.find((c) => c.id === choice.caseId)
      const expected = selectArm(f.manifest.design.incumbent, c)
      assert.equal(choice.arms.incumbent, expected.requested)
      if (choice.excluded) assert.equal(choice.arms.adaptive, expected.requested)
    }
  }
})

test('the cheap single model can win and no fake team calls are charged', () => {
  const r = study({ scenario: 'retain' }).report()
  assert.equal(r.gate.verdict, 'retain')
  assert.equal(r.gate.bestStatic, 'light')
  assert.equal(r.calibration.rule, null)
  assert.equal(r.comparison.light, 0)
  assert.equal(r.stats.adaptive.roles.worker.calls, 0)
})

test('a cheaper worker does not prove that adding a team pays off', () => {
  const f = study()
  for (const [i, a] of f.manifest.allocations.entries()) {
    if (!a.arm.startsWith('team')) continue
    const r = f.run.trials[i].rounds[0]
    const proof = f.proof.trials[i].rounds[0]
    const e = r.sessions[0].events
    e.attempts[0].usage.inputTokens += 1400
    e.usage.inputTokens += 1400
    proof.sessions[0].usage.inputTokens += 1400
    e.observedCostUsd += 0.014
  }
  const b = f.batch(),
    r = analyzePlans(f.manifest, [b])
  assert.equal(r.gate.verdict, 'retain')
  assert(r.eligibleOnly.contrasts.teamLightVsTeamStrong.savings > 0)
  assert(r.eligibleOnly.contrasts.teamLightVsStrong.savings < 0)
  const files = planArtifacts(r, b.rows)
  assert.match(files['report.md'], /启动分工尚无成本收益/)
})

test('missing worker removes all comparative savings, including paired-subset and CI estimates', () => {
  const f = study({ scenario: 'insufficient' })
  const r = f.report()
  assert.equal(r.gate.verdict, 'insufficient')
  assert.equal(r.gate.reason, 'EVIDENCE_GAP')
  assert.equal(r.audit.complete, r.audit.allocated - 1)
  assert.equal(r.audit.gaps.MISSING_SESSION, 1)
  assert.equal(r.ci, null)
  assert(Object.values(r.comparison).every((s) => s === null))
  assert(Object.values(r.eligibleOnly.contrasts).every((s) => s.savings === null))
  assert.equal(r.stats.teamLight.costPerSuccess, null)
  assert(r.stats.teamLight.knownUsd > 0)
  const files = planArtifacts(r, f.batch().rows)
  assert(!files['report.html'].includes('<script'))
  assert.match(files['report.html'], /default-src 'none'/)
  assert.match(files['report.html'], /<td data-label="通过项 \/ 总数"/)
  assert.match(files['report.md'], /MISSING_SESSION/)
  assert.deepEqual(Object.keys(files).sort(), [
    'decisions.json',
    'findings.json',
    'report.html',
    'report.json',
    'report.md',
  ])
})

test('missing price leaves known partial costs, cancelled and missing assignments are not deleted', () => {
  const incomplete = study({
    edit: (d) => {
      d.routes.light.prices = null
    },
  }).report()
  assert.equal(incomplete.gate.verdict, 'insufficient')
  assert.equal(incomplete.stats.light.costPerSuccess, null)
  assert(incomplete.audit.gaps.MISSING_PRICE > 0)
  assert(incomplete.audit.knownUsd > 0)
  const f = study()
  const i = f.index((c, a) => c.split === 'holdout' && a.arm === 'strong')
  f.proof.trials[i].rounds[0].outcome = 'cancelled'
  const cancelled = f.report()
  assert.equal(cancelled.stats.strong.n, 12)
  assert.equal(cancelled.stats.strong.success, 11)
  assert.equal(cancelled.stats.strong.billed, 12)
  f.proof.trials.splice(i, 1)
  f.run.trials.splice(i, 1)
  const missing = f.report()
  assert.equal(missing.stats.strong.n, 12)
  assert.equal(missing.stats.strong.billed, 11)
  assert.equal(missing.audit.gaps.MISSING, 1)
  assert.equal(missing.stats.strong.costPerSuccess, null)
  assert.equal(missing.ci, null)
})

test('an unobserved project has only diagnostics and can never trigger an execution decision', () => {
  const f = study()
  const r = analyzePlans(f.manifest, [])
  assert.equal(r.audit.complete, 0)
  assert.equal(r.audit.gaps.MISSING, f.manifest.allocations.length)
  assert.equal(r.gate.verdict, 'insufficient')
  assert.equal(r.stats.adaptive.costPerSuccess, null)
  assert.equal(r.activatable, false)
  assert.equal(reconcileExecution(f.manifest, []).rows.length, f.manifest.allocations.length)
})

test('even a complete repository-format experiment only produces an offline review', () => {
  const f = study({
    edit: (d) => {
      d.kind = 'repository'
    },
  })
  const shift = f.manifest.registeredAt - f.run.trials[0].rounds[0].startedAt + 1
  for (const [i, trial] of f.run.trials.entries()) {
    trial.rounds[0].startedAt += shift
    f.proof.trials[i].rounds[0].checkedAt += shift
    f.proof.trials[i].observedUntil += shift
  }
  f.proof.runDigest = fingerprint(f.run)
  const now = f.proof.trials.at(-1).observedUntil + 1
  const batch = importExecutionBatch(f.manifest, f.run, f.proof, { now })
  const result = analyzePlans(f.manifest, [batch], { now })
  assert.equal(result.kind, 'repository')
  assert.equal(result.audit.complete, f.manifest.allocations.length)
  assert.equal(result.gate.verdict, 'review')
  assert.equal(result.activatable, false)
  assert(!result.package)
  assert.equal(result.provenance.registeredAt, f.manifest.registeredAt)
  assert.equal(analyzePlans(f.manifest, [batch], { now: now - 10 }).gate.reason, 'FUTURE_EVIDENCE')
})

test('repeat count and variants cannot manufacture groups, and unknown tasks remain separate', () => {
  const f = study({
    groups: 1,
    edit: (d) => {
      d.repeats = 3
      d.cases.push({
        ...d.cases[0],
        id: 'extra',
        group: 'unknown',
        task: 'other',
        split: 'unknown',
        inputSha256: hash('unknown'),
      })
    },
  })
  const r = f.report()
  assert(r.reasons.includes('FEW_GROUPS'))
  assert(r.reasons.includes('FEW_ELIGIBLE_GROUPS'))
  assert.equal(r.groups.holdout['local-fix'], 1)
  assert.equal(r.unknown.allocated, 6)
  assert.equal(r.holdout.n, 18)
  assert.equal(r.gate.verdict, 'insufficient')
  const ineligible = study({
    edit: (d) => d.cases.forEach((c) => (c.delegationAllowed = false)),
  }).report()
  assert(ineligible.reasons.includes('NO_ELIGIBLE_CASES'))
  assert.equal(ineligible.eligibleOnly.n, 0)
  assert.equal(ineligible.stats.teamLight.roles.worker.calls, 0)
})

test('insufficient bootstrap tails, stale data and extra evidence never produce savings', () => {
  const f = study({
    edit: (d) => {
      d.gates.resamples = 200
    },
  })
  assert.equal(f.report().gate.reason, 'TOO_FEW_RESAMPLES')
  const normal = study()
  const expired = analyzePlans(normal.manifest, [normal.batch()], {
    now: Date.parse(normal.manifest.design.expiresAt),
  })
  assert.equal(expired.gate.reason, 'EXPIRED')
  assert.equal(expired.ci, null)
  normal.run.trials.push({ runId: hash('not-registered') })
  const r = normal.report()
  assert.equal(r.gate.reason, 'QUARANTINED')
  assert.equal(r.gate.bestStatic, null)
  assert.equal(r.comparison.strong, null)
})
