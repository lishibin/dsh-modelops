import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build, inputs, refresh, report } from '../scripts/testdata.mjs'
import { importRun, reconcile } from '../src/importer.mjs'
import { plan, verifyPlan } from '../src/plan.mjs'
import { fingerprint, hash } from '../src/util.mjs'
import { analyze } from '../src/analyze.mjs'
import { proofTemplate } from '../src/store.mjs'

test('manifest integrity, no group leakage, duplicate cases or silent unknown settings', () => {
  const { m } = build()
  assert.equal(m.allocations.length, 144)
  assert.equal(new Set(m.allocations.map((a) => a.runId)).size, 144)
  const changed = structuredClone(m)
  changed.allocations.pop()
  assert.throws(() => verifyPlan(changed), /modified/)
  const d = structuredClone(m.design)
  d.cases.at(-1).group = d.cases[0].group
  assert.throws(() => plan(d), /leakage/)
  for (const edit of [
    (d) => d.cases.push(d.cases[0]),
    (d) => (d.routes.light.prices.inputUsdPerMTokens = -1),
    (d) => (d.gates.minPass = 2),
    (d) => (d.gates.undeclared = true),
    (d) => (d.cases[0].task = 'constructor'),
    (d) => (d.cases[0].id = 'a|c'),
    (d) => (d.repeats = 0),
    (d) => (d.evalVersion = 'latest'),
    (d) => (d.project = '<script>'),
  ]) {
    const copy = structuredClone(m.design)
    edit(copy)
    assert.throws(() => plan(copy))
  }
})
test('100 planned tasks with 90 exported have a 90%, never 100%, confirmation rate', () => {
  const s = build('retain', 17)
  // Keep 100 holdout tasks (102 original) and all calibration tasks.
  const excluded = s.m.design.cases.splice(-2).map((c) => c.id)
  for (const k of ['light', 'strong']) {
    s[k].run.cases = s[k].run.cases.filter((t) => !excluded.includes(t.caseId))
    s[k].proof.trials = s[k].proof.trials.filter((t) => !excluded.includes(t.caseId))
  }
  s.light.run.cases.splice(-10)
  const r = report(refresh(s))
  assert.equal(r.stats.light.n, 100)
  assert.equal(r.stats.light.success, 90)
  assert.equal(r.stats.light.costPerSuccess, null)
  assert.equal(r.audit.gaps.MISSING, 10)
  assert.equal(r.gate.verdict, 'insufficient')
  assert.equal(r.savings.strong, null)
})
test('no proof, missing controls, answer-only checks or missing grades cannot grant a pass', () => {
  const s = build()
  const bare = importRun(s.m, 'strong', s.strong.run)
  assert.equal(bare.rows[0].rawPass, true)
  assert.equal(bare.rows[0].outcome, 'unknown')
  assert.equal(bare.rows[0].costUsd, null)
  const blank = proofTemplate(s.m, 'strong', s.strong.run)
  assert.equal(blank.trials[0].actual, null)
  const empty = importRun(s.m, 'strong', s.strong.run, blank)
  assert.equal(empty.rows[0].outcome, 'unknown')
  const enriched = reconcile(s.m, [bare, inputs(s)[1]])
  assert.equal(enriched.conflicts, 0)
  assert.equal(enriched.rows[1].outcome, 'pass')
  s.strong.proof.controls[0].noop = true
  s.strong.proof.controls[1].negative = true
  s.strong.proof.controls[2].positive = false
  s.strong.proof.trials[3].checked = false
  s.strong.run.cases[4].grade = { checkError: 'private data' }
  delete s.strong.run.cases[5].grade
  const batch = inputs(refresh(s))[1]
  assert(batch.rows.slice(0, 6).every((r) => r.outcome !== 'pass'))
  assert.equal(batch.rows[4].outcome, 'environment')
  assert(!JSON.stringify(batch).includes('private data'))
})
test('import does not follow paths or store answers, absolute paths, audit text or arbitrary fields', () => {
  const s = build()
  const t = s.light.run.cases[0]
  t.tracePath = '/private/secret/session.jsonl'
  t.judge = { rationale: 'secret', finalAnswerScore: 9999 }
  t.error = 'secret'
  s.light.run.caseInputs[0].prompt = 'secret'
  s.light.proof.trials[0].payload = 'secret'
  s.light.run.aggregate = { costUsd: 123456789 }
  const out = inputs(refresh(s))[0]
  assert(!JSON.stringify(out).match(/secret|123456789/))
  assert.equal(out.rows[0].reportedCostUsd, 0.01)
})
test('swapped arm, incorrect digest, seed, benchmark, changed run or verifier reject import', () => {
  const { m, light: l } = build()
  assert.throws(() => importRun(m, 'strong', l.run), /Wrong/)
  for (const patch of [
    { seed: 8 },
    { trials: 7 },
    { benchmarkSha256: hash('forged') },
    { benchmark: 'another' },
  ])
    assert.throws(() => importRun(m, 'light', { ...l.run, ...patch }))
  assert.throws(() => importRun(m, 'light', { ...l.run, edited: true }, l.proof), /Evidence/)
  assert.throws(() => importRun(m, 'light', l.run, { ...l.proof, verifierVersion: 'wrong' }), /Evidence/)
})
test('unknown status, cancellation, timeout, missing cost or route all stay visible', () => {
  const s = build()
  const { run, proof } = s.light
  run.cases[0].status = 'error'
  run.cases[1].timedOut = true
  proof.trials[2].cancelled = true
  run.cases[3].metrics.costUsd = null
  proof.trials[4].actual.backend = 'redirect'
  run.cases[5].metrics.costUsd = 0
  run.cases[6].exitCode = 1
  const [b] = inputs(refresh(s))
  assert.deepEqual(
    b.rows.slice(0, 3).map((r) => r.outcome),
    ['error', 'timeout', 'cancelled'],
  )
  assert(b.rows.slice(3, 6).every((r) => r.costUsd === null))
  assert.equal(b.rows[6].outcome, 'fail')
  assert.equal(b.rows[6].costUsd, 0.01)
  assert.equal(report(s).gate.verdict, 'insufficient')
})
test('attempt charges add exactly once with a matching ledger and a priced retry', () => {
  const s = build()
  const t = s.light.run.cases[0],
    e = s.light.proof.trials[0]
  t.metrics.retries = 1
  assert(inputs(refresh(s))[0].rows[0].gaps.includes('ATTEMPT_GAP'))
  const log = {
    runId: e.runId,
    terminal: 'completed',
    gaps: [],
    retries: 1,
    source: 'fixture',
    session: hash('test-id'),
    attempts: ['assistant/attempt', 'assistant/message'].map((type, i) => ({
      type,
      seq: i + 4,
      id: fingerprint(['fixture', hash('test-id'), i + 4]),
      route: e.actual,
      usage: structuredClone(t.metrics.tokens),
    })),
  }
  e.events = log
  const row = inputs(s)[0].rows[0]
  assert.deepEqual(row.gaps, [])
  assert.equal(row.costUsd, 0.02)
  assert.equal(row.reportedCostUsd, 0.01)
  log.attempts[1].usage.inputTokens++
  assert(inputs(s)[0].rows[0].gaps.includes('COST_CONFLICT'))
  log.attempts.push(log.attempts[0])
  assert.throws(() => inputs(s), /duplicate attempt/)
})
test('reimport is idempotent; contradictions, unknown records and duplicate traces cannot disappear', () => {
  const s = build(),
    [light, strong] = inputs(s)
  const clean = analyze(s.m, [light, strong])
  const repeated = analyze(s.m, [light, strong, light])
  assert.deepEqual(clean, repeated)
  const changed = structuredClone(light)
  changed.rows[0].outcome = 'fail'
  const broken = analyze(s.m, [light, strong, changed])
  assert.equal(broken.audit.conflicts, 1)
  assert.equal(broken.gate.verdict, 'insufficient')
  s.light.run.cases.push({ caseId: 'unknown-case', trial: 1 })
  s.light.run.cases[1].traceSha256 = s.light.run.cases[0].traceSha256
  const duplicate = report(refresh(s))
  assert.equal(duplicate.audit.conflicts, 2)
  assert.equal(duplicate.audit.quarantined, 1)
  assert.notEqual(duplicate.version, clean.version)
})
test('mismatched prompt inputs block pairing without storing their content', () => {
  const s = build()
  s.light.run.caseInputs[0].prompt = 'replacement'
  s.light.proof.runDigest = fingerprint(s.light.run)
  const r = report(s)
  assert.equal(r.audit.conflicts, 2)
  assert.equal(r.gate.verdict, 'insufficient')
})
