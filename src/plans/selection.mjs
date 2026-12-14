import { calibrate, choices, passes } from '../policy.mjs'
import { selectArm } from '../routing.mjs'
import { risk, summarize } from '../statistics.mjs'
import { eligible, exclusion, planArms } from './design.mjs'

export function planReason(policy, c) {
  const blocked = exclusion(c)
  if (blocked) return blocked
  if (policy.ready === false) return 'CALIBRATION_INCOMPLETE'
  if (!policy.rule) return 'KEEP_INCUMBENT'
  return risk(c) <= policy.rule.cutoff ? 'AT_OR_BELOW_CUTOFF' : 'DELEGATE'
}

export function planChoices(policy) {
  const { strong, light, fixed } = choices(policy.singles)
  const incumbent = (c) => selectArm(policy.incumbent, c).requested
  const team = (arm) => (c) => (eligible(c) ? arm : fixed(c))
  const basic = { strong, light, teamStrong: team('teamStrong'), teamLight: team('teamLight') }
  const fixedPlan = (c) => basic[policy.byTask[c.task] ?? 'strong'](c)
  const adaptive = (c) => {
    if (planReason(policy, c) !== 'DELEGATE') return incumbent(c)
    return policy.rule.arm
  }
  return { ...basic, fixed, fixedPlan, incumbent, adaptive }
}

// Fit only on the calibration side. Always consider doing no delegation.
// Ties favor the incumbent and then the simpler plan, never more workers.
export function calibratePlans(calibration, d) {
  const singles = calibrate(calibration, { ...d, featureVersion: 'files-lines-v1' })
  const incumbent = d.incumbent ?? {
    strategy: 'calibrated-pair',
    fixedByTask: singles.byTask,
    fixedVerified: false,
    threshold: singles.threshold,
  }
  const policy = {
    singles,
    incumbent,
    incumbentSource: d.incumbent ? 'registered' : 'refit',
    byTask: {},
    rule: null,
  }
  const base = planChoices(policy)
  const ready = singles.ready && calibration.every((p) => planArms.every((a) => !p[a]?.gaps.length))
  for (const task of Object.keys(d.tasks)) {
    const subset = calibration.filter((p) => p.c.task === task)
    const ref = summarize(subset, base.strong, d.tasks)
    let best = Infinity
    policy.byTask[task] = 'strong'
    if (ready)
      for (const a of planArms) {
        const result = summarize(subset, base[a], d.tasks)
        if (passes(result, ref, d) && result.costPerSuccess < best) {
          best = result.costPerSuccess
          policy.byTask[task] = a
        }
      }
  }
  const curve = []
  if (ready) {
    const scores = [
      ...new Set(calibration.filter((p) => eligible(p.c)).map((p) => risk(p.c))),
    ].sort((a, b) => a - b)
    const ref = summarize(calibration, base.strong, d.tasks)
    let best = Infinity
    const consider = (rule) => {
      const pick = planChoices({ ...policy, rule }).adaptive
      const result = summarize(calibration, pick, d.tasks)
      const feasible = passes(result, ref, d)
      curve.push({
        rule,
        feasible,
        pass: result.pass,
        costPerSuccess: result.costPerSuccess,
        p95Ms: result.p95Ms,
      })
      if (feasible && result.costPerSuccess < best) {
        policy.rule = rule
        best = result.costPerSuccess
      }
    }
    consider(null)
    for (const cutoff of [...scores.slice(0, -1).reverse(), -1]) {
      for (const arm of ['teamStrong', 'teamLight']) consider({ arm, cutoff })
    }
  }
  return { ...policy, ready, curve }
}
