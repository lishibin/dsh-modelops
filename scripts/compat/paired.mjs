// Real isolated DSH + unmodified dsh-eval, deterministic local adapter.
import { runBenchmark } from './node_modules/dsh-eval/lib/runner.js'
import { join, resolve, dirname, sep } from 'node:path'
import { writeFileSync, readFileSync, realpathSync } from 'node:fs'
import assert from 'node:assert/strict'
import { root, url } from '../host-env.mjs'
import { fixtureTasks, selfCheck } from '../../examples/invoice/checks.mjs'
import { inspectLog } from '../../src/events.mjs'
import { fingerprint, readJson } from '../../src/util.mjs'
import { arms } from '../../src/plan.mjs'
import { fixture } from '../../src/demo.mjs'
import { initialize, proofTemplate, ingest, generate } from '../../src/store.mjs'

assert(
  process.env.DSH_TEST_BIN && process.env.MODELOPS_COMPAT === 'isolated',
  'Run npm run smoke:paired',
)
const dir = resolve('study')
const design = fixture().manifest.design
design.dshVersion = process.env.DSH_TEST_VERSION
design.experimentId = 'paired-smoke'
design.cases = fixtureTasks.map((task) => ({
  id: task,
  task,
  group: task,
  split: 'holdout',
  files: 1,
  lines: 10,
}))
const cases = fixtureTasks.map((task) => ({
  id: task,
  prompt: task,
  expected: { checkArgv: [process.execPath, join(root, 'scripts/compat/check-task.mjs'), task] },
}))
for (const arm of arms) {
  const r = design.routes[arm]
  r.provider = 'local-modelops-test'
  r.reasoningEffort = null
  r.benchmarkSha256 = fingerprint({ cases, model: arm, prices: r.prices })
}
const manifest = initialize(dir, design)
for (const arm of arms) {
  const r = design.routes[arm]
  const patch = resolve(arm + '.yml')
  writeFileSync(
    patch,
    '- id: session-title-llm\n  disabled: true\n' +
      "- id: session-persistence-jsonl\n  config:\n    root: !!js dshHomePath('sessions')\n    compression: none\n" +
      '- id: agent-default-model\n  config:\n    provider: local-modelops-test\n    model: ' +
      arm +
      '\n' +
      '- insert:\n    - id: recorder\n      name: ' +
      JSON.stringify(url('scripts/recording-adapter.mjs')) +
      '\n    - id: dsh-modelops\n      name: ' +
      JSON.stringify(url('src/plugin.mjs')) +
      '\n',
  )
  const native = await runBenchmark({
    name: design.benchmark,
    profile: 'headless',
    trials: 1,
    seed: design.seed,
    concurrency: 1,
    timeoutMs: 60000,
    model: arm,
    pricing: { [arm]: r.prices },
    sourceSha256: r.benchmarkSha256,
    command: [process.execPath, join(root, 'scripts/compat/launch.mjs'), patch],
    cases,
    baseDir: process.cwd(),
  })
  const run = JSON.parse(JSON.stringify(native))
  const proof = proofTemplate(manifest, arm, run)
  proof.controls = fixtureTasks.map((caseId) => ({ caseId, ...selfCheck(caseId) }))
  for (const [i, t] of run.cases.entries()) {
    assert.equal(t.status, 'completed', t.error)
    assert.equal(t.exitCode, 0)
    const file = realpathSync(t.tracePath)
    assert(file.startsWith(realpathSync(run.tempRoot) + sep))
    const work = join(dirname(dirname(file)), 'workspace')
    const receipt = proof.trials[i]
    const events = inspectLog(readFileSync(file, 'utf8'), {
      source: 'paired',
      runId: receipt.runId,
      planned: r,
      prices: r.prices,
    })
    assert.deepEqual(events.gaps, [])
    assert.equal(events.observedCostUsd, t.metrics.costUsd)
    const verification = readJson(join(work, 'verified.json'))
    assert.equal(verification.passed, t.grade.taskSuccess)
    Object.assign(receipt, verification, {
      actual: readJson(join(work, 'actual.json')),
      events,
      costComplete: true,
    })
  }
  ingest(dir, arm, run, proof)
}
const { report: r } = generate(dir)
assert.equal(r.audit.allocated, 6)
assert.equal(r.audit.billed, 6)
assert.deepEqual(r.audit.gaps, {})
assert.equal(r.stats.strong.success, 3)
assert.equal(r.stats.light.success, 2)
assert.equal(r.gate.verdict, 'insufficient')
assert(r.reasons.includes('FEW_GROUPS'))
console.log(
  JSON.stringify({
    host: design.dshVersion,
    evalVersion: design.evalVersion,
    backend: 'test adapter',
    assignments: r.audit.allocated,
    billed: r.audit.billed,
    strongPass: r.stats.strong.success,
    lightPass: r.stats.light.success,
    verdict: r.gate.verdict,
    reasons: r.reasons,
  }),
)
