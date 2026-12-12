import { check, count, digest, fingerprint, hash, money, record } from './util.mjs'
import { arms, KEY } from './plan.mjs'
import { sameRoute } from './events.mjs'
import { costUsd, sumTokens, tokens } from './usage.mjs'

const near = (a, b) => money(a) && money(b) && Math.abs(a - b) <= 1e-12 * Math.max(1, a, b)
const same = (a, b) => fingerprint(a) === fingerprint(b)
const priceEqual = (a, b) => record(a) && record(b) && same(a, b)
const retryCount = (m) => (count(m?.retries) ? m.retries : null)
const cleanTiming = (ms) => (count(ms) && ms <= 86_400_000 ? ms : null)

function indexUnique(rows, key) {
  check(Array.isArray(rows), 'Expected evidence rows')
  const map = new Map()
  for (const row of rows) {
    const k = key(row)
    check(!map.has(k), 'Duplicate evidence key')
    map.set(k, row)
  }
  return map
}

// Evidence is supplied by a trusted, independent repository verifier. Never open
// tracePath, execute a check command or trust a prompt embedded in run.json.
function proofIndex(plan, arm, run, proof) {
  if (!proof) return { controls: new Map(), trials: new Map() }
  check(
    proof.version === 1 &&
      proof.manifestId === plan.manifestId &&
      proof.arm === arm &&
      proof.runDigest === fingerprint(run) &&
      proof.verifierVersion === plan.design.verifierVersion,
    'Evidence does not match this manifest, run, verifier or route',
  )
  const controls = indexUnique(proof.controls, (c) => c.caseId)
  const trials = indexUnique(proof.trials, (t) => KEY(t.caseId, t.trial, arm))
  return { controls, trials }
}

// One billed source per execution. A ledger can recover usage from failed attempts
// omitted by eval, but the overlapping assistant/message subtotal must reconcile.
function account(m, e, route, pricing, issues) {
  const base = tokens(m?.tokens)
  if (
    base &&
    (m.totalTokens !== Object.values(base).reduce((a, b) => a + b, 0) ||
      m.contextTokens !== base.inputTokens + base.cacheReadTokens + base.cacheWriteTokens)
  ) {
    issues.add('TOKEN_TOTAL_MISMATCH')
  }
  const reported = money(m?.costUsd) ? m.costUsd : null
  const expected = costUsd(base, pricing)
  const priced = priceEqual(pricing, route.prices)
  if (!priced) issues.add('PRICE_SNAPSHOT')
  let billed = base,
    attempts = count(m?.steps) ? m.steps : 0
  let details = null,
    source = 'eval'
  if (e?.events) {
    const log = e.events
    const list = log.attempts
    check(Array.isArray(list) && list.length <= 10000, 'Invalid attempt list')
    check(typeof log.source === 'string' && digest(log.session), 'Missing ledger identity')
    const ids = new Set()
    let previous = -1
    details = list.map((a) => {
      check(
        a.id === fingerprint([log.source, log.session, a.seq]) &&
          count(a.seq) &&
          a.seq > previous &&
          !ids.has(a.id) &&
          ['assistant/message', 'assistant/attempt'].includes(a.type),
        'Invalid or duplicate attempt',
      )
      previous = a.seq
      ids.add(a.id)
      const matches = sameRoute(route, a.route)
      if (!matches) issues.add('HEADER_MISMATCH')
      return { id: a.id, seq: a.seq, type: a.type, usage: tokens(a.usage), headerMatches: matches }
    })
    attempts = details.length
    if (
      !Array.isArray(log.gaps) ||
      log.gaps.length ||
      !attempts ||
      (retryCount(m) !== null && log.retries !== m.retries)
    )
      issues.add('LEDGER_GAP')
    if (
      !count(log.retries) ||
      attempts <= log.retries ||
      !count(m?.steps) ||
      attempts < m.steps + log.retries
    )
      issues.add('RETRY_GAP')
    const subtotal = sumTokens(
      details.filter((a) => a.type === 'assistant/message').map((a) => a.usage),
    )
    billed = sumTokens(details.map((a) => a.usage))
    if (base && !same(base, subtotal) && !same(base, billed)) issues.add('COST_CONFLICT')
    source = 'events'
  } else if (retryCount(m) !== 0 || !attempts) issues.add('ATTEMPT_GAP')
  if (e?.costComplete !== true) issues.add('COST_UNATTESTED')
  if (reported === null || !base || !near(expected, reported))
    issues.add('COST_MISSING_OR_INCONSISTENT')
  if (!billed || !Object.values(billed).some((n) => n > 0)) issues.add('MISSING_USAGE')
  const cost = costUsd(billed, route.prices)
  if (cost === null) issues.add('PRICE_MISSING')
  const valid = issues.size === 0
  return {
    usage: billed,
    costUsd: valid ? cost : null,
    reportedCostUsd: reported,
    attempts,
    details,
    source,
    retries: retryCount(m),
  }
}

function normalize(plan, arm, trial, assignment, proof, inputHash, pricing, importedIssues) {
  const { design: d } = plan,
    route = d.routes[arm]
  const key = KEY(assignment.caseId, assignment.trial, arm)
  const control = proof.controls.get(assignment.caseId)
  const receipt = proof.trials.get(key)
  const trace = digest(trial.traceSha256) ? trial.traceSha256 : null
  const e = trace && receipt?.traceSha256 === trace ? receipt : null
  const gaps = new Set(importedIssues)
  if (!trace || !e) gaps.add('NO_TRIAL_EVIDENCE')
  if (e?.runId !== assignment.runId) gaps.add('RUN_BINDING')
  const verifiedRoute =
    sameRoute(route, e?.actual) &&
    e.actual.revision === route.revision &&
    e.actual.backend === route.backend &&
    (route.endpointSha256 === undefined || e.actual.endpointSha256 === route.endpointSha256)
  if (!verifiedRoute) gaps.add('BACKEND_UNVERIFIED')
  if (e?.events && e.events.runId !== assignment.runId) gaps.add('EVENT_BINDING')
  if (!inputHash) gaps.add('INPUT_MISSING')
  const bill = account(trial.metrics, e, route, pricing, gaps)
  const validControls =
    control?.positive === true && control.negative === false && control.noop === false
  if (!validControls) gaps.add('CONTROL_FAILURE')
  const passedCheck = trial.grade?.taskSuccess
  const rawPass = typeof passedCheck === 'boolean' ? passedCheck : null
  const checked =
    validControls &&
    e?.runId === assignment.runId &&
    verifiedRoute &&
    !gaps.has('EVENT_BINDING') &&
    !gaps.has('HEADER_MISMATCH') &&
    e?.checked === true &&
    rawPass !== null &&
    e.passed === rawPass &&
    !Object.hasOwn(trial.grade ?? {}, 'checkError')
  let outcome = 'unknown'
  if (trial.timedOut === true) outcome = 'timeout'
  else if (e?.cancelled === true || e?.events?.terminal === 'aborted') outcome = 'cancelled'
  else if (e?.environmentError === true || trial.grade?.checkError != null) outcome = 'environment'
  else if (trial.status === 'error') outcome = 'error'
  else if (
    trial.status === 'completed' &&
    trial.timedOut === false &&
    checked &&
    Number.isInteger(trial.exitCode)
  ) {
    outcome = trial.exitCode === 0 && rawPass ? 'pass' : 'fail'
    if (outcome === 'pass' && e.events && e.events.terminal !== 'completed') {
      gaps.add('TERMINAL_MISMATCH')
      outcome = 'unknown'
    }
  }
  if (['unknown', 'environment', 'error'].includes(outcome)) gaps.add('UNVERIFIED_OUTCOME')
  const wallMs = cleanTiming(e?.wallMs)
  if (wallMs === null) gaps.add('WALL_TIME_MISSING')
  return {
    ...assignment,
    trace,
    inputHash,
    trialDigest: fingerprint(trial),
    outcome,
    rawPass,
    wallMs,
    traceMs: cleanTiming(trial.metrics?.latencyMs),
    ...bill,
    verifiedRoute,
    gaps: [...gaps].sort(),
  }
}

export function importRun(plan, arm, run, proof) {
  check(arms.includes(arm), 'Expected route light or strong')
  const d = plan.design,
    route = d.routes[arm]
  check(
    record(run) && run.model === route.model && run.benchmark === d.benchmark,
    'Wrong benchmark or model',
  )
  check(
    Array.isArray(run.cases) &&
      run.cases.length <= 100000 &&
      run.trials === d.repeats &&
      run.seed === d.seed,
    'Wrong case list, trial count or seed',
  )
  check(
    run.benchmarkSha256 === undefined || run.benchmarkSha256 === route.benchmarkSha256,
    'Benchmark digest mismatch',
  )
  const importedIssues = run.benchmarkSha256 ? [] : ['BENCHMARK_UNVERIFIED']
  if (
    d.kind === 'repository' &&
    (!count(run.createdAt) ||
      run.createdAt < plan.registeredAt ||
      run.createdAt > Date.now() + 60_000)
  )
    importedIssues.push('UNREGISTERED_BATCH')
  const assignments = new Map(
    plan.allocations.filter((x) => x.arm === arm).map((x) => [KEY(x.caseId, x.trial, arm), x]),
  )
  const evidence = proofIndex(plan, arm, run, proof)
  const inputs = indexUnique(run.caseInputs ?? [], (c) => c.caseId)
  const rows = [],
    quarantined = []
  for (const t of run.cases) {
    check(record(t) && typeof t.caseId === 'string' && count(t.trial), 'Bad trial record')
    const assignment = assignments.get(KEY(t.caseId, t.trial, arm))
    if (!assignment) {
      quarantined.push(fingerprint(t))
      continue
    }
    const prompt = inputs.get(t.caseId)?.prompt
    const inputHash = typeof prompt === 'string' && prompt.length ? hash(prompt) : null
    const row = normalize(
      plan,
      arm,
      t,
      assignment,
      evidence,
      inputHash,
      run.pricing,
      importedIssues,
    )
    rows.push(row)
  }
  return { version: 1, manifestId: plan.manifestId, arm, rows, quarantined }
}

export function reconcile(plan, batches) {
  const expected = new Map(plan.allocations.map((a) => [a.runId, a]))
  const accepted = new Map(),
    conflicts = new Set(),
    extra = new Set()
  for (const batch of batches) {
    check(
      batch.manifestId === plan.manifestId && batch.version === 1 && arms.includes(batch.arm),
      'Foreign ledger batch',
    )
    for (const entry of batch.quarantined) extra.add(entry)
    for (const r of batch.rows) {
      const a = expected.get(r.runId)
      check(
        a && a.arm === batch.arm && r.caseId === a.caseId && a.trial === r.trial && a.arm === r.arm,
        'Ledger assignment mismatch',
      )
      const prev = accepted.get(r.runId)
      if (!prev || same(prev, r)) accepted.set(r.runId, r)
      else if (
        prev.trace &&
        prev.trialDigest === r.trialDigest &&
        prev.trace === r.trace &&
        prev.inputHash === r.inputHash &&
        prev.rawPass === r.rawPass &&
        prev.reportedCostUsd === r.reportedCostUsd &&
        prev.gaps.includes('NO_TRIAL_EVIDENCE') !== r.gaps.includes('NO_TRIAL_EVIDENCE')
      ) {
        // A later verifier receipt can enrich an otherwise identical diagnostic export.
        if (!r.gaps.includes('NO_TRIAL_EVIDENCE')) accepted.set(r.runId, r)
      } else conflicts.add(r.runId)
    }
  }
  const seen = new Map()
  for (const r of accepted.values()) {
    for (const key of [r.trace, ...(r.details ?? []).map((a) => a.id)].filter(Boolean)) {
      if (seen.has(key) && seen.get(key) !== r.runId) {
        conflicts.add(r.runId)
        conflicts.add(seen.get(key))
      } else seen.set(key, r.runId)
    }
    const other = accepted.get(
      fingerprint([plan.manifestId, r.caseId, r.trial, r.arm === 'light' ? 'strong' : 'light']),
    )
    if (other && other.inputHash !== r.inputHash) {
      conflicts.add(r.runId)
      conflicts.add(other.runId)
    }
  }
  const rows = plan.allocations.map((a) => {
    const existing = accepted.get(a.runId)
    if (existing && !conflicts.has(a.runId)) return existing
    return {
      ...a,
      outcome: 'unknown',
      rawPass: null,
      costUsd: null,
      reportedCostUsd: null,
      wallMs: null,
      attempts: 0,
      trace: null,
      usage: null,
      gaps: [conflicts.has(a.runId) ? 'CONFLICT' : 'MISSING'],
    }
  })
  return { rows, quarantined: extra.size, conflicts: conflicts.size }
}
