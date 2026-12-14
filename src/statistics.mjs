// Build paired tasks first. A request-level retry never receives its own weight.
export function pairRows(plan, rows) {
  const byId = new Map(plan.design.cases.map((c) => [c.id, c]))
  const paired = new Map()
  for (const row of rows) {
    const key = row.caseId + ':' + row.trial
    if (!paired.has(key)) paired.set(key, { c: byId.get(row.caseId), trial: row.trial })
    paired.get(key)[row.arm] = row
  }
  return [...paired.values()]
}

// A pre-execution ordering, not a predicted probability. No outcome or model text
// is consulted at decision time. Quantization also bounds the threshold search.
export const risk = (c) => Math.floor(2 * Math.log2(c.files + 1) + Math.log2(c.lines + 1))

function weightedP95(times) {
  times.sort((a, b) => a.ms - b.ms)
  let weight = 0
  for (const t of times) {
    weight += t.weight
    if (weight >= 0.95 - 1e-12) return t.ms
  }
  return times.at(-1)?.ms ?? null
}
export function summarize(pairs, decide, tasks) {
  const groups = new Map()
  for (const p of pairs) {
    if (!groups.has(p.c.task)) groups.set(p.c.task, [])
    groups.get(p.c.task).push(p)
  }
  const totalWeight = [...groups.keys()].reduce((sum, k) => sum + (tasks[k]?.weight ?? 1), 0)
  const times = [],
    categories = {}
  let pass = 0,
    meanSpend = 0,
    billed = 0,
    knownUsd = 0,
    successes = 0,
    calls = 0,
    heavy = 0
  let strongSelections = 0,
    rawPass = 0,
    pricedReports = 0,
    reportedUsd = 0,
    missingAttempts = false
  for (const [task, values] of groups) {
    const weight = (tasks[task]?.weight ?? 1) / totalWeight
    let ok = 0,
      spend = 0,
      nBilled = 0
    for (const p of values) {
      const arm = decide(p.c)
      const row = p[arm]
      if (row.outcome === 'pass') ok++
      if (row.rawPass === true) rawPass++
      if (row.costUsd !== null) {
        spend += row.costUsd
        nBilled++
      }
      if (row.reportedCostUsd !== null) {
        reportedUsd += row.reportedCostUsd
        pricedReports++
      }
      if (row.wallMs !== null) times.push({ ms: row.wallMs, weight: weight / values.length })
      if (!row.attempts) missingAttempts = true
      calls += row.attempts
      if (arm === 'strong') strongSelections++
      heavy += row.strongAttempts ?? (arm === 'strong' ? row.attempts : 0)
    }
    const n = values.length
    categories[task] = {
      n,
      success: ok,
      pass: ok / n,
      costPerSuccess: nBilled === n && ok ? spend / ok : null,
    }
    pass += weight * (ok / n)
    meanSpend += weight * (spend / n)
    successes += ok
    knownUsd += spend
    billed += nBilled
  }
  const n = pairs.length
  return {
    n,
    success: successes,
    rawPass,
    pass: n ? pass : null,
    billed,
    knownUsd,
    reportedUsd,
    pricedReports,
    meanSpend: n && billed === n ? meanSpend : null,
    costPerSuccess: n && billed === n && pass > 0 ? meanSpend / pass : null,
    p95Ms: n && times.length === n ? weightedP95(times) : null,
    strongSelections,
    strongCallRate: !missingAttempts && calls ? heavy / calls : null,
    categories,
  }
}
export const savings = (candidate, other) =>
  candidate.costPerSuccess !== null && other.costPerSuccess > 0
    ? 1 - candidate.costPerSuccess / other.costPerSuccess
    : null

function random(seed) {
  let state = seed >>> 0
  return () => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0
    return state / 4294967296
  }
}
export function strata(sample) {
  const map = new Map()
  for (const p of sample) {
    if (!map.has(p.c.task)) map.set(p.c.task, new Map())
    const groups = map.get(p.c.task)
    if (!groups.has(p.c.group)) groups.set(p.c.group, [])
    groups.get(p.c.group).push(p)
  }
  return [...map.entries()].map(([task, groups]) => [task, [...groups.values()]])
}
export function groupCounts(sample) {
  return Object.fromEntries(strata(sample).map(([task, groups]) => [task, groups.length]))
}
function endpoints(stats, tasks) {
  const metrics = {}
  for (const [name, s] of Object.entries(stats)) {
    metrics[name + '.pass'] = s.pass
    metrics[name + '.latency'] = s.p95Ms
    if (name !== 'strong') {
      metrics[name + '.quality'] = s.pass - stats.strong.pass
      for (const [k, t] of Object.entries(tasks))
        if (t.critical) {
          metrics[name + '.critical.' + k] = s.categories[k].pass - stats.strong.categories[k].pass
        }
    }
    if (name !== 'adaptive') metrics['savings.' + name] = savings(stats.adaptive, s)
  }
  return metrics
}
export function measure(pairs, choices, tasks) {
  return Object.fromEntries(
    Object.entries(choices).map(([name, decide]) => [name, summarize(pairs, decide, tasks)]),
  )
}

// Stratified paired cluster bootstrap. Every draw carries both routes, all
// repeats and sibling cases of an issue together. Frozen policies are not refit.
export function intervals(sample, choices, d) {
  const groups = strata(sample).map(([, v]) => v)
  const rand = random(d.seed)
  const point = endpoints(measure(sample, choices, d.tasks), d.tasks)
  const names = Object.keys(point)
  const tail = (1 - d.gates.confidence) / (2 * names.length)
  const B = d.gates.resamples
  const samples = Object.fromEntries(names.map((name) => [name, []]))
  for (let i = 0; i < B; i++) {
    const draw = []
    for (const clusters of groups) {
      for (let j = 0; j < clusters.length; j++) {
        const picked = clusters[Math.floor(rand() * clusters.length)]
        for (const item of picked) draw.push(item)
      }
    }
    const values = endpoints(measure(draw, choices, d.tasks), d.tasks)
    for (const name of names) samples[name].push(values[name])
  }
  const bounds = {}
  const off = Math.max(0, Math.floor(tail * B) - 1)
  for (const name of names) {
    const a = samples[name]
    if (a.some((v) => !Number.isFinite(v))) {
      bounds[name] = null
      continue
    }
    a.sort((x, y) => x - y)
    bounds[name] = [Math.min(a[off], point[name]), Math.max(a[B - 1 - off], point[name])]
  }
  return {
    confidence: d.gates.confidence,
    resamples: B,
    endpoints: names.length,
    tailDraws: Math.floor(tail * B),
    bounds,
  }
}
