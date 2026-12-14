import { arms } from './plan.mjs'
import { sameRoute } from './events.mjs'
import { groupCounts, risk, summarize } from './statistics.mjs'

// Pure, local and advisory. An explicit choice belongs to the caller. Fallback
// is checked against the *current* endpoint and authorization, like every route.
export function decide({
  manual,
  requested,
  baseline = 'strong',
  allowed,
  registered,
  routes,
  requirement,
  active = true,
}) {
  if (manual) return { action: 'keep', reason: 'MANUAL_SELECTION' }
  const rejects = []
  for (const key of new Set(active ? [requested, baseline] : [baseline])) {
    const planned = routes?.[key],
      actual = registered?.[key]
    let reason
    if (!arms.includes(key) || !Array.isArray(allowed) || !allowed.includes(key)) reason = 'DENIED'
    else if (
      !sameRoute(planned, actual) ||
      !planned.backend ||
      !planned.revision ||
      planned.backend !== actual.backend ||
      planned.revision !== actual.revision
    )
      reason = 'ENDPOINT_MISMATCH'
    else if (actual.authorized !== true || actual.dataAllowed !== true) reason = 'UNAUTHORIZED'
    else if (
      !Number.isSafeInteger(requirement?.context) ||
      requirement.context < 1 ||
      !Number.isSafeInteger(actual.context) ||
      actual.context < requirement.context ||
      !['tools', 'modalities'].every(
        (k) =>
          Array.isArray(actual[k]) &&
          Array.isArray(requirement[k]) &&
          requirement[k].every((v) => actual[k].includes(v)),
      )
    )
      reason = 'UNSUPPORTED'
    if (!reason)
      return { action: active && key === requested ? 'select' : 'fallback', route: key, rejects }
    rejects.push({ route: arms.includes(key) ? key : null, reason })
  }
  return { action: 'abstain', reason: 'NO_ELIGIBLE_ROUTE', rejects }
}

const strong = () => 'strong'
const light = () => 'light'
const quote = (s) => s.costPerSuccess ?? Infinity
export function choices(policy) {
  const fixed = (c) => (Object.hasOwn(policy.byTask, c.task) ? policy.byTask[c.task] : 'strong')
  const adaptive = (c) => {
    if (!Object.hasOwn(policy.byTask, c.task)) return 'strong'
    if (
      policy.threshold === null ||
      !Number.isSafeInteger(c.files) ||
      !Number.isSafeInteger(c.lines)
    )
      return fixed(c)
    return risk(c) <= policy.threshold ? 'light' : 'strong'
  }
  return { strong, light, fixed, adaptive }
}
export function passes(s, ref, d) {
  const g = d.gates
  return (
    s.n > 0 &&
    s.costPerSuccess !== null &&
    s.p95Ms !== null &&
    s.p95Ms <= g.maxP95Ms &&
    s.pass >= g.minPass &&
    s.pass - ref.pass >= -g.nonInferiority &&
    Object.keys(s.categories).every(
      (k) =>
        !d.tasks[k]?.critical || s.categories[k].pass - ref.categories[k].pass >= -g.criticalDrop,
    )
  )
}

export function calibrate(sample, d) {
  const groups = groupCounts(sample)
  const byTask = {}
  const complete = sample.every((p) => arms.every((a) => !p[a].gaps.length))
  const ready = complete && Object.keys(d.tasks).every((k) => groups[k] >= d.gates.minGroups)
  for (const task of Object.keys(d.tasks)) {
    const subset = sample.filter((p) => p.c.task === task)
    const ref = summarize(subset, strong, d.tasks),
      cheap = summarize(subset, light, d.tasks)
    byTask[task] = ready && passes(cheap, ref, d) && quote(cheap) < quote(ref) ? 'light' : 'strong'
  }
  const ref = summarize(sample, strong, d.tasks)
  const lightStats = summarize(sample, light, d.tasks)
  const single =
    ready && passes(lightStats, ref, d) && (!passes(ref, ref, d) || quote(lightStats) < quote(ref))
      ? 'light'
      : 'strong'
  const curve = []
  let best = Infinity,
    threshold = null
  if (ready) {
    const scores = [...new Set(sample.map((p) => risk(p.c)))].sort((a, b) => a - b)
    for (const cutoff of [-1, ...scores]) {
      const stats = summarize(sample, (c) => (risk(c) <= cutoff ? 'light' : 'strong'), d.tasks)
      const feasible = passes(stats, ref, d)
      curve.push({
        cutoff,
        feasible,
        pass: stats.pass,
        costPerSuccess: stats.costPerSuccess,
        strongCallRate: stats.strongCallRate,
        p95Ms: stats.p95Ms,
      })
      if (feasible && quote(stats) < best) {
        best = quote(stats)
        threshold = cutoff
      }
    }
  }
  return { ready, single, byTask, threshold, curve, groups, featureVersion: d.featureVersion }
}

export function gateCandidate(d, intervals, stats) {
  const bounds = intervals.bounds
  const { minPass, nonInferiority, maxP95Ms, criticalDrop, minSavings } = d.gates
  const classify = (name, limit, lower = true) => {
    const range = bounds[name]
    if (!range) return 'uncertain'
    if (lower) return range[0] >= limit ? 'pass' : range[1] < limit ? 'fail' : 'uncertain'
    return range[1] <= limit ? 'pass' : range[0] > limit ? 'fail' : 'uncertain'
  }
  const quality = {}
  for (const name of Object.keys(stats)) {
    const checks = [classify(name + '.pass', minPass), classify(name + '.latency', maxP95Ms, false)]
    if (name !== 'strong') {
      checks.push(classify(name + '.quality', -nonInferiority))
      for (const [k, t] of Object.entries(d.tasks))
        if (t.critical) checks.push(classify(name + '.critical.' + k, -criticalDrop))
    }
    quality[name] = checks.includes('fail')
      ? 'fail'
      : checks.includes('uncertain')
        ? 'uncertain'
        : 'pass'
  }
  const controls = Object.keys(stats).filter((name) => name !== 'adaptive')
  const eligible = controls
    .filter((k) => quality[k] === 'pass' && stats[k].costPerSuccess !== null)
    .sort((a, b) => stats[a].costPerSuccess - stats[b].costPerSuccess)
  const result = (verdict, reason) => ({
    verdict,
    reason,
    quality,
    bestStatic: eligible[0] ?? null,
  })
  if (quality.adaptive === 'fail') return result('retain', 'QUALITY_OR_LATENCY')
  if (eligible.some((k) => stats[k].costPerSuccess === 0))
    return result('retain', 'ZERO_COST_BASELINE')
  const savings = eligible.map((k) => classify('savings.' + k, minSavings))
  if (savings.includes('fail')) return result('retain', 'STATIC_WINS')
  if (!eligible.length) return result('insufficient', 'NO_STATIC_CONTROL')
  if (Object.values(quality).includes('uncertain'))
    return result('insufficient', 'QUALITY_UNCERTAIN')
  if (savings.includes('uncertain')) return result('insufficient', 'SAVINGS_UNCERTAIN')
  return result('publishable', 'ALL_GATES_PASS')
}
