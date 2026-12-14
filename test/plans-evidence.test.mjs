import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  costUsd,
  executionPlan,
  exclusion,
  importExecutionBatch,
  planProofTemplate,
  reconcileExecution,
  roles,
  roundId,
  slotId,
  sumTokens,
  verifyExecutionPlan,
  verifyPlan,
} from '../src/index.mjs'
import { fingerprint, hash } from '../src/util.mjs'
import { planDesign, fixtureForDesign } from '../src/plans/demo.mjs'

function small() {
  const d = planDesign('publishable', 1)
  d.cases = d.cases.slice(0, 1)
  const { manifest, run, proof } = fixtureForDesign(d)
  const i = manifest.allocations.findIndex((a) => a.arm === 'teamLight')
  const t = run.trials[i],
    p = proof.trials[i],
    r = t.rounds[0],
    verified = p.rounds[0]
  return { manifest, run, proof, i, t, p, r, verified }
}
function ingest(f) {
  f.proof.runDigest = fingerprint(f.run)
  return importExecutionBatch(f.manifest, f.run, f.proof)
}
const row = (f) => ingest(f).rows[f.i]

test('v2 allocates only the allowed arms, reproducibly, per matched case and trial', () => {
  const d = planDesign('publishable', 1)
  d.repeats = 2
  const a = executionPlan(d)
  assert.deepEqual(verifyExecutionPlan(a), executionPlan(d))
  assert.throws(() => verifyPlan(a), /design/)
  assert.deepEqual(roles('teamStrong'), { root: 'strong', worker1: 'strong', worker2: 'strong' })
  assert.deepEqual(roles('teamLight'), { root: 'strong', worker1: 'light', worker2: 'light' })
  assert.equal(new Set(a.allocations.map((v) => v.runId)).size, 80)
  for (const c of d.cases)
    for (const trial of [1, 2]) {
      const block = a.allocations.filter((v) => v.caseId === c.id && v.trial === trial)
      assert.deepEqual(
        block.map((v) => v.arm).sort(),
        c.coupled ? ['light', 'strong'] : ['light', 'strong', 'teamLight', 'teamStrong'],
      )
      assert.deepEqual(
        block.map((v) => v.runId),
        block.map((v) => v.runId).sort(),
      )
    }
  a.allocations.reverse()
  assert.throws(() => verifyExecutionPlan(a), /modified/)
  assert.notEqual(executionPlan({ ...d, seed: d.seed + 1 }).manifestId, a.manifestId)
})

test('unknown boundaries, coupling, denied data and unknown categories remain separate exclusions', () => {
  const d = planDesign('publishable', 1)
  const c = d.cases[0]
  for (const [partial, reason] of [
    [{ parts: null }, 'UNKNOWN_BOUNDARY'],
    [{ parts: 1 }, 'SINGLE_PART'],
    [{ coupled: true }, 'COUPLED'],
    [{ independentChecks: false }, 'SHARED_CHECK'],
    [{ delegationAllowed: false }, 'NOT_AUTHORIZED'],
    [{ readOnlyWorkers: false }, 'WRITABLE_WORKERS'],
    [{ split: 'unknown', task: 'unknown' }, 'UNKNOWN_CATEGORY'],
  ]) {
    const changed = { ...c, ...partial }
    assert.equal(exclusion(changed), reason)
    assert.equal(executionPlan({ ...d, cases: [changed] }).allocations.length, 2)
  }
  assert.throws(() => executionPlan({ ...d, cases: [{ ...c, parts: -1 }] }), /part count/)
  assert.throws(
    () => executionPlan({ ...d, execution: { ...d.execution, splitSha256: null } }),
    /fingerprint/,
  )
  assert.throws(() => executionPlan({ ...d, cases: [{ ...c, prompt: 'private' }] }), /fields/)
  assert.throws(
    () => executionPlan({ ...d, cases: [c, { ...c, id: 'b', group: 'other', split: 'holdout' }] }),
    /leakage/,
  )
})

test('two workers are independently charged and parallel time stops at final verification', () => {
  const f = small()
  const s = row(f)
  assert.deepEqual(s.gaps, [])
  assert.equal(s.wallMs, 1050)
  assert.equal(s.attempts, 4)
  assert.equal(s.strongAttempts, 2)
  assert.equal(s.outcome, 'pass')
  assert.equal(s.firstPass, true)
  assert.equal(s.reworks, 0)
  assert.equal(s.interventions, 0)
  assert.equal(s.humanMs, null)
  assert.equal(s.reportedCostUsd, null)
  assert.equal(s.subscriptionUnits, null)
  const total = f.r.sessions.reduce((n, t) => n + t.events.observedCostUsd, 0)
  assert.equal(s.costUsd, total)
  for (const session of f.verified.sessions)
    Object.assign(session, { paidUsd: 0.1, subscriptionUnits: 3 })
  const paid = row(f)
  assert.equal(paid.costUsd, total)
  assert(Math.abs(paid.reportedCostUsd - 0.3) < 1e-12)
  assert.equal(paid.subscriptionUnits, 9)
})

test('identical settlement replay is idempotent and conflicting replay blocks accounting', () => {
  const f = small()
  const before = row(f)
  const ev = f.r.sessions[0].events
  ev.attempts.push(structuredClone(ev.attempts[0]))
  assert.deepEqual(row(f), before)
  ev.attempts.at(-1).usage.outputTokens++
  const s = row(f)
  assert(s.gaps.includes('EVENT_CONFLICT'))
  assert.equal(s.costUsd, null)
})

test('one more retry has its own settlement, cost and dispatch, not a second success', () => {
  const f = small()
  const s = f.r.sessions[1].events,
    receipt = f.verified.sessions[1]
  const before = row(f)
  const extra = structuredClone(s.attempts[0])
  extra.seq++
  extra.id = fingerprint([s.source, s.session, extra.seq])
  extra.type = 'assistant/attempt'
  s.attempts.push(extra)
  s.retries++
  assert(row(f).gaps.includes('DISPATCH_COUNT'))
  receipt.dispatches++
  s.usage = sumTokens(s.attempts.map((a) => a.usage))
  receipt.usage = s.usage
  s.observedCostUsd = costUsd(s.usage, f.manifest.design.routes.light.prices)
  const retried = row(f)
  assert.deepEqual(retried.gaps, [])
  assert.equal(retried.attempts, 5)
  assert.equal(retried.outcome, 'pass')
  assert(retried.costUsd > before.costUsd)
})

test('proof for the wrong run or manifest never authorizes import and new proof defaults are blank', () => {
  const f = small()
  const blank = planProofTemplate(f.manifest, f.run)
  assert.equal(blank.trials[0].rounds[0].checked, null)
  assert.equal(blank.trials[0].rounds[0].sessions[0].actual, null)
  assert(
    importExecutionBatch(f.manifest, f.run, blank).rows.every(
      (r) => r.costUsd === null && r.outcome === 'unknown',
    ),
  )
  f.t.inputSha256 = hash('edited')
  assert.throws(() => importExecutionBatch(f.manifest, f.run, f.proof), /Proof/)
  assert(row(f).gaps.includes('INPUT_MISMATCH'))
  f.proof.verifierVersion = 'other'
  assert.throws(() => ingest(f), /Proof/)
})

test('untrusted records cannot substitute a partial, moved or unverified session', () => {
  const mutations = [
    ['SESSION_COUNT', (f) => f.r.sessions.pop()],
    ['SESSION_COUNT', (f) => f.verified.sessions.pop()],
    ['SESSION_COUNT', (f) => f.r.sessions.push({ slot: 'worker3' })],
    ['SESSION_BINDING', (f) => (f.r.sessions[1].events.runId = f.t.runId)],
    ['ROUTE_MISMATCH', (f) => (f.verified.sessions[1].actual.endpointSha256 = hash('other'))],
    ['ROUTE_MISMATCH', (f) => (f.verified.sessions[1].actual.revision = 'r2')],
    ['ROUTE_MISMATCH', (f) => (f.verified.sessions[1].actual.reasoningEffort = 'high')],
    ['PROTOCOL_MISMATCH', (f) => (f.proof.snapshot = hash('fork'))],
    ['PROTOCOL_MISMATCH', (f) => (f.proof.verifierSha256 = hash('other'))],
    ['WORKER_MISMATCH', (f) => (f.r.sessions[1].parentSession = hash('other'))],
    ['WORKER_MISMATCH', (f) => (f.verified.sessions[1].activationId = null)],
    ['WORKER_MISMATCH', (f) => (f.verified.sessions[1].readOnly = false)],
    ['WORKER_MISMATCH', (f) => (f.r.sessions[1].stopReason = null)],
    ['REUSED_IDENTITY', (f) => (f.r.sessions[2].activationId = f.r.sessions[1].activationId)],
    ['HEADER_MISMATCH', (f) => (f.r.sessions[2].events.attempts[0].route.model = 'strong')],
    ['USAGE_MISMATCH', (f) => f.verified.sessions[0].usage.outputTokens++],
    ['USAGE_MISMATCH', (f) => delete f.verified.sessions[1].usage.cacheReadTokens],
    ['INVALID_SETTLEMENT', (f) => (f.r.sessions[1].events.attempts[0].id = hash('forged'))],
    ['COST_MISMATCH', (f) => (f.r.sessions[1].events.observedCostUsd = 500)],
    ['CONTROL_FAILURE', (f) => (f.proof.controls[0].noop = true)],
    ['UNVERIFIED_OUTCOME', (f) => (f.verified.checked = false)],
    ['UNCONFIRMED_BILL', (f) => (f.verified.costComplete = false)],
    ['ROOT_TERMINAL', (f) => (f.r.sessions[0].events.terminal = 'aborted')],
    ['SESSION_GAP', (f) => f.r.sessions[0].events.gaps.push('MULTIPLE_TURNS')],
    ['OBSERVATION_GAP', (f) => f.r.gaps.push('UNBOUND_WORKER')],
    ['INVALID_TIME', (f) => (f.verified.checkedAt = f.r.startedAt - 1)],
    ['SESSION_TIME', (f) => (f.verified.checkedAt = f.r.startedAt + 50)],
    ['INTERVENTIONS_UNKNOWN', (f) => (f.p.interventions = null)],
    ['INVALID_FOLLOW_UP', (f) => (f.p.observedUntil = Date.now() + 60000)],
    ['REWORK_CHAIN', (f) => (f.r.reworkOf = f.t.runId)],
    ['ROUND_COUNT', (f) => f.p.rounds.pop()],
  ]
  for (const [code, mutate] of mutations) {
    const f = small()
    mutate(f)
    const s = row(f)
    assert(s.gaps.includes(code), code + ' missing from ' + s.gaps.join(','))
    assert.equal(s.costUsd, null, code)
  }
})

test('failure, cancellation and timeout remain in the denominator with known costs', () => {
  for (const outcome of ['fail', 'timeout', 'cancelled', 'error', 'blocked']) {
    const f = small()
    f.verified.outcome = outcome
    if (outcome === 'cancelled') f.r.sessions[0].events.terminal = 'aborted'
    const s = row(f)
    assert.equal(s.outcome, outcome)
    assert(s.costUsd > 0)
    assert.equal(s.firstPass, false)
  }
})

function addRework(f) {
  const again = structuredClone(f.r),
    verified = structuredClone(f.verified)
  const rid = roundId(f.t.runId, 1)
  again.id = verified.id = rid
  again.reworkOf = f.t.runId
  again.startedAt += 10000
  verified.checkedAt += 10000
  verified.outcome = 'pass'
  for (const [i, s] of again.sessions.entries()) {
    const ev = s.events,
      receipt = verified.sessions[i]
    ev.session = receipt.session = hash('reworked-' + i)
    ev.runId = slotId(rid, s.slot)
    if (i) {
      s.parentSession = again.sessions[0].events.session
      receipt.activationId = s.activationId = hash('reworked-activation-' + i)
    }
    for (const a of ev.attempts) a.id = fingerprint([ev.source, ev.session, a.seq])
  }
  f.t.rounds.push(again)
  f.p.rounds.push(verified)
  f.p.interventions++
  f.p.humanMs = 1700
  f.p.observedUntil = f.verified.checkedAt + 60000
}

test('rework beginning outside the registered window is excluded from complete comparisons', () => {
  const f = small()
  addRework(f)
  f.t.rounds[1].startedAt += 60000
  f.p.rounds[1].checkedAt += 60000
  f.p.observedUntil = f.p.rounds[1].checkedAt
  assert.deepEqual(row(f).gaps, ['REWORK_OUTSIDE_WINDOW'])
})

test('trial starts, not the import order, are checked within the randomized block', () => {
  const f = small()
  f.run.trials.reverse()
  f.proof.trials.reverse()
  assert(reconcileExecution(f.manifest, [ingest(f)]).rows.every((r) => !r.gaps.length))
  f.run.trials[0].rounds[0].startedAt -= 3000
  const result = reconcileExecution(f.manifest, [ingest(f)])
  assert.deepEqual(result.rows.at(-1).gaps, ['ORDER_MISMATCH'])
  assert.equal(result.rows.at(-1).costUsd, null)
})

test('only a matching, append-only follow-up can complete a pending observation', () => {
  const f = small()
  f.verified.outcome = 'fail'
  f.p.observedUntil = f.verified.checkedAt + 500
  const pending = ingest(f)
  assert.deepEqual(pending.rows[f.i].gaps, ['FOLLOW_UP_PENDING'])
  assert.equal(pending.rows[f.i].costUsd, null)
  addRework(f)
  const final = ingest(f)
  const s = final.rows[f.i]
  assert.deepEqual(s.gaps, [])
  assert.equal(s.outcome, 'pass')
  assert.equal(s.firstPass, false)
  assert.equal(s.reworks, 1)
  assert.equal(s.interventions, 1)
  assert.equal(s.humanMs, 1700)
  assert.equal(s.attempts, 8)
  assert.equal(s.wallMs, 11050)
  assert(Math.abs(s.costUsd - 2 * pending.rows[f.i].knownUsd) < 1e-12)
  for (const list of [
    [pending, final],
    [final, pending, pending],
  ]) {
    const result = reconcileExecution(f.manifest, list)
    assert.equal(result.conflicts, 0)
    assert.deepEqual(result.rows[f.i], s)
  }
  f.verified.outcome = 'pass'
  const conflict = ingest(f)
  const result = reconcileExecution(f.manifest, [pending, conflict])
  assert.equal(result.conflicts, 1)
  assert.equal(result.rows[f.i].costUsd, null)
})

test('cross-arm identity reuse flags both owners, including a changed source alias', () => {
  const f = small()
  const other = f.run.trials.find((t) => t.runId !== f.t.runId).rounds[0].sessions[0].events
  other.session = f.r.sessions[1].events.session
  other.source = 'other'
  const result = reconcileExecution(f.manifest, [ingest(f)])
  assert.equal(result.conflicts, 2)
  assert.equal(result.rows.filter((r) => r.gaps.includes('CONFLICT')).length, 2)
})

test('only allowlisted receipts and aggregates enter the durable ledger', () => {
  const f = small()
  const secret = 'raw-sensitive-input'
  f.t.prompt = secret
  f.r.sessions[1].events.attempts[0].message = secret
  f.verified.checkOutput = secret
  f.verified.sessions[2].actual.key = secret
  const saved = ingest(f)
  assert(!JSON.stringify(saved).includes(secret))
  assert.equal(saved.rows[f.i].gaps.length, 0)
  f.run.trials.push({ runId: hash('unallocated'), raw: secret })
  const extra = ingest(f)
  assert.equal(extra.quarantined.length, 1)
  assert(!JSON.stringify(extra).includes(secret))
  assert.equal(reconcileExecution(f.manifest, [extra]).quarantined, 1)
})
