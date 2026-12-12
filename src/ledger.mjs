import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { appendOnce, controlRoot, loadVersion } from './control.mjs'
import { receipt } from './dispatch.mjs'
import { fields } from './plan.mjs'
import { limit } from './routing.mjs'
import { check, count, digest, fingerprint, hash, id, money, readJson } from './util.mjs'
import { sameRoute } from './events.mjs'
import { assertDirectory } from './store.mjs'

function acceptancePath(dir, runId) {
  return join(controlRoot(dir), 'runs', hash(id(runId, 'run ID')) + '.acceptance.json')
}

export function acceptanceTemplate(dir, runId) {
  const run = receipt(dir, runId)
  check(run.claimId && digest(run.summary?.session), 'Missing a settled session receipt')
  return {
    schema: 1,
    runId,
    receiptSha256: fingerprint(run),
    session: run.summary.session,
    verifierVersion: run.verifierVersion,
    checkSha256: null,
    controls: { positive: null, negative: null, noop: null },
    checked: null,
    passed: null,
    actual: null,
    costComplete: null,
    wallMs: null,
  }
}

function validateAcceptance(run, policy, value) {
  fields(
    value,
    'schema runId receiptSha256 session verifierVersion checkSha256 controls checked passed actual costComplete wallMs',
    'acceptance',
  )
  check(
    value.schema === 1 &&
      run.runId === value.runId &&
      fingerprint(run) === value.receiptSha256 &&
      value.session === run.summary?.session &&
      digest(value.session) &&
      digest(value.checkSha256) &&
      value.verifierVersion === run.verifierVersion &&
      value.verifierVersion === policy.access.verifierVersion,
    'Acceptance not bound to this run, session or verifier',
  )
  fields(value.controls, 'positive negative noop', 'acceptance controls')
  const { positive, negative, noop } = value.controls
  check(positive === true && negative === false && noop === false, 'Verifier self-check failed')
  check(
    typeof value.checked === 'boolean' &&
      typeof value.costComplete === 'boolean' &&
      (value.checked ? typeof value.passed === 'boolean' : value.passed === null) &&
      (value.wallMs === null || (count(value.wallMs) && value.wallMs <= 86400000)),
    'Invalid acceptance fields',
  )
  if (value.passed) check(run.state === 'COMPLETED', 'Only a completed task can pass')
  const target = policy.access.routes[run.decision.route]
  if (value.actual !== null) {
    fields(
      value.actual,
      'provider model reasoningEffort backend revision endpointSha256',
      'actual route',
    )
    check(
      sameRoute(target, value.actual) &&
        value.actual.backend === target.backend &&
        value.actual.revision === target.revision &&
        value.actual.endpointSha256 === target.endpointSha256,
      'Backend evidence differs from the confirmed route',
    )
  }
  if (value.costComplete)
    check(
      value.actual &&
        !run.summary.gaps?.length &&
        money(run.summary.observedCostUsd) &&
        run.summary.attempts?.length > 0 &&
        run.summary.attempts.every((a) => sameRoute(a.route, target)),
      'Cannot certify incomplete cost evidence',
    )
  return value
}

export function importAcceptance(dir, value) {
  const runId = id(value?.runId, 'run ID')
  const run = receipt(dir, runId)
  const policy = loadVersion(dir, run.decision.version)
  validateAcceptance(run, policy, value)
  const file = acceptancePath(dir, runId)
  let duplicate = false
  try {
    appendOnce(file, value)
  } catch (error) {
    if (error.code !== 'EEXIST') throw error
    check(
      fingerprint(readJson(file, limit)) === fingerprint(value),
      'Conflicting acceptance. Original preserved.',
    )
    duplicate = true
  }
  return { runId, duplicate, passed: value.passed, costComplete: value.costComplete }
}

export function inspectReceipt(dir, runId) {
  const run = receipt(dir, runId)
  const file = acceptancePath(dir, runId)
  if (!existsSync(file)) return run
  const policy = loadVersion(dir, run.decision.version)
  const acceptance = validateAcceptance(run, policy, readJson(file, limit))
  const outcome = acceptance.checked ? (acceptance.passed ? 'PASS' : 'FAIL') : 'UNVERIFIED'
  return { ...run, acceptance, outcome }
}

function summarize(rows) {
  const confirmed = rows.filter((r) => r.acceptance?.costComplete)
  const passed = rows.filter((r) => r.outcome === 'PASS').length
  const times = rows
    .map((r) => r.acceptance?.wallMs)
    .filter(count)
    .sort((a, b) => a - b)
  const observed = rows.map((r) => r.summary?.observedCostUsd).filter(money)
  const observedUsd = observed.reduce((a, b) => a + b, 0)
  const states = {}
  for (const run of rows) states[run.state] = (states[run.state] ?? 0) + 1
  return {
    assigned: rows.length,
    passed,
    passRate: rows.length ? passed / rows.length : null,
    unverified: rows.filter((r) => !r.acceptance?.checked).length,
    states,
    billed: confirmed.length,
    observed: observed.length,
    observedUsd,
    costPerSuccess: passed && confirmed.length === rows.length ? observedUsd / passed : null,
    p95Ms:
      times.length && times.length === rows.length
        ? times[Math.ceil(0.95 * times.length) - 1]
        : null,
    budgetWarnings: rows.filter(
      (r) =>
        r.decision.budget?.warning === 'BUDGET_WARNING' || r.observedWarning === 'BUDGET_WARNING',
    ).length,
    fallback: rows.filter((r) => r.decision.action === 'fallback').length,
  }
}

// All original claims remain in the denominator, including crashes. Descriptive
// groups are not a paired experiment and cannot estimate counterfactual savings.
export function ledger(dir) {
  const root = join(controlRoot(dir), 'runs')
  assertDirectory(root)
  const rows = [],
    groups = new Map()
  const files = readdirSync(root)
    .filter((f) => !f.endsWith('.tmp'))
    .sort()
  const names = new Set(files)
  for (const file of files) {
    check(/^[a-f0-9]{64}\.(claim|receipt|acceptance)\.json$/.test(file), 'Unexpected task record')
    const key = file.slice(0, 64)
    check(names.has(key + '.claim.json'), 'Missing task claim')
    if (!file.endsWith('.claim.json')) continue
    const { runId } = readJson(join(root, file), limit)
    check(hash(id(runId)) === key, 'Task claim digest mismatch')
    const row = inspectReceipt(dir, runId)
    rows.push(row)
    const { version, task, strategy, route } = row.decision
    const identity = { version, task, strategy, route }
    const stratum = fingerprint(identity)
    if (!groups.has(stratum)) groups.set(stratum, { identity, rows: [] })
    groups.get(stratum).rows.push(row)
  }
  return {
    schema: 1,
    scope: 'observed-tasks',
    total: summarize(rows),
    groups: [...groups.values()].map((g) => ({ ...g.identity, ...summarize(g.rows) })),
  }
}
