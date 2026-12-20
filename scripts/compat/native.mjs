// Launched with an isolated HOME, no credentials, local test adapter and no user input.
import { runBenchmark } from './node_modules/dsh-eval/lib/runner.js'
import { join } from 'node:path'
import { writeFileSync, readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { root, url } from '../host-env.mjs'
import { inspectLog } from '../../src/events.mjs'
import { hash } from '../../src/util.mjs'
import { importRun } from '../../src/importer.mjs'
import { plan } from '../../src/plan.mjs'
import { fixture } from '../../src/demo.mjs'

assert(
  process.env.DSH_TEST_BIN && process.env.MODELOPS_COMPAT === 'isolated',
  'Run npm run smoke:compat',
)
const patch = join(process.cwd(), 'adapter.yml')
const prices = {
  inputUsdPerMTokens: 1,
  cacheReadUsdPerMTokens: 0.5,
  cacheWriteUsdPerMTokens: 1,
  outputUsdPerMTokens: 2,
}
writeFileSync(
  patch,
  '- id: session-title-llm\n  disabled: true\n' +
    "- id: session-persistence-jsonl\n  config:\n    root: !!js dshHomePath('sessions')\n    compression: none\n" +
    '- id: agent-default-model\n  config:\n    provider: local-modelops-test\n    model: light\n' +
    '- insert:\n    - id: recorder\n      name: ' +
    JSON.stringify(url('scripts/recording-adapter.mjs')) +
    '\n    - id: dsh-modelops\n      name: ' +
    JSON.stringify(url('src/plugin.mjs')) +
    '\n',
)
const run = await runBenchmark({
  name: 'modelops-native',
  profile: 'headless',
  trials: 1,
  seed: 42,
  concurrency: 1,
  timeoutMs: 60000,
  model: 'light',
  pricing: { light: prices },
  sourceSha256: hash('native'),
  command: [process.execPath, join(root, 'scripts/compat/launch.mjs'), patch],
  cases: [
    { id: 'first', prompt: 'local fixture', expected: { answerRegex: 'modelops-fixture-response' } },
  ],
  baseDir: process.cwd(),
})
const trial = run.cases[0]
assert.equal(trial.status, 'completed', trial.error)
assert.equal(trial.exitCode, 0)
assert.equal(trial.grade.taskSuccess, true)
assert.equal(trial.trial, 1)
assert.equal(trial.metrics.tokens.inputTokens, 32)
const events = inspectLog(readFileSync(trial.tracePath, 'utf8'), {
  source: 'native',
  runId: 'first',
  prices,
})
assert.equal(events.terminal, 'completed')
assert.deepEqual(events.gaps, [])
assert.equal(events.observedCostUsd, trial.metrics.costUsd)
const d = fixture().manifest.design
d.dshVersion = process.env.DSH_TEST_VERSION
d.benchmark = run.benchmark
d.cases = [{ ...d.cases[0], id: 'first' }]
d.routes.light = {
  ...d.routes.light,
  ...events.attempts[0].route,
  prices,
  benchmarkSha256: run.benchmarkSha256,
}
const imported = importRun(plan(d), 'light', JSON.parse(JSON.stringify(run)))
assert.equal(imported.rows[0].reportedCostUsd, events.observedCostUsd)
assert.equal(imported.rows[0].outcome, 'unknown') // answerRegex is not verification
assert.equal(imported.rows[0].costUsd, null)
assert(!JSON.stringify(imported).includes('local fixture'))
assert(!JSON.stringify(imported).includes(trial.tracePath))
console.log(
  JSON.stringify({
    actualEval: true,
    status: trial.status,
    turn: events.terminal,
    actualCostUsd: events.observedCostUsd,
    route: events.attempts[0].route,
    tokens: events.usage,
  }),
)
