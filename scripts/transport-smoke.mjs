import { strict as assert } from 'node:assert'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { isolated, requiredHost, url } from './host-env.mjs'
import { setup, example } from './runtime-data.mjs'
import { createProfile } from '../src/profile.mjs'
import { endpointHash } from '../src/host.mjs'
import { json, hash } from '../src/util.mjs'
import { acceptanceTemplate, importAcceptance, ledger } from '../src/ledger.mjs'

const home = mkdtempSync(join(tmpdir(), 'modelops-transport-'))
const original = process.cwd()
try {
  const work = join(home, 'work')
  mkdirSync(work)
  const { env } = isolated(home)
  process.chdir(work)
  env.DEEPSEEK_BASE_URL = 'https://messages.modelops.invalid/anthropic'
  env.DEEPSEEK_API_KEY = 'local-fixture-only-no-service'
  env.MODELOPS_LOCAL_MESSAGES = join(home, 'messages.jsonl')
  env.NODE_OPTIONS = '--import=' + url('scripts/local-messages.mjs')
  const models = { light: 'deepseek-flash', strong: 'deepseek-v4-pro' }
  const connection = {
    provider: 'deepseek-official',
    models,
    endpointSha256: endpointHash(env.DEEPSEEK_BASE_URL),
  }
  const { dir } = setup(home, { connection })
  createProfile(env.DSH_HOME)
  const calls = () =>
    existsSync(env.MODELOPS_LOCAL_MESSAGES)
      ? readFileSync(env.MODELOPS_LOCAL_MESSAGES, 'utf8').trim().split('\n').map(JSON.parse)
      : []
  const file = join(work, 'task.json')
  const invoke = (command, args = [], status = 0) => {
    const result = spawnSync(
      process.execPath,
      [env.DSH_TEST_BIN, 'modelops', command, dir, file, ...args],
      { cwd: work, env, encoding: 'utf8', timeout: 45000, input: 'test-only' },
    )
    if (result.error) throw result.error
    assert.equal(result.status, status, (result.stderr + result.stdout).slice(-2200))
    return JSON.parse(result.stdout)
  }
  for (const [i, arm] of ['light', 'strong'].entries()) {
    const task = { ...example('integration-' + arm), lines: i === 0 ? 12 : 1000 }
    writeFileSync(file, json(task))
    const plan = invoke('preview')
    assert.equal(plan.route, arm, json(plan))
    assert.equal(calls().length, i)
    const result = invoke('run', ['--confirm', plan.confirm])
    const observed = calls()[i]
    assert.equal(result.answer, 'test-response')
    assert.equal(observed.model, models[arm])
    assert.equal(observed.effort, plan.selection.reasoningEffort)
    assert.equal(observed.stream, true)
    assert.equal(result.receipt.summary.observedCostUsd, i === 0 ? 0.000147 : 0.00147)
    assert.deepEqual(result.receipt.summary.attempts[0].route, plan.selection)
    const proof = acceptanceTemplate(dir, task.runId)
    importAcceptance(dir, {
      ...proof,
      checked: true,
      passed: i === 0,
      wallMs: 1000 + i,
      checkSha256: hash('check' + i),
      controls: { positive: true, negative: false, noop: false },
      costComplete: true,
      actual: {
        provider: connection.provider,
        model: observed.model,
        reasoningEffort: observed.effort,
        backend: 'fixture-' + arm,
        revision: 'r1',
        endpointSha256: connection.endpointSha256,
      },
    })
  }
  const totals = ledger(dir).total
  assert.equal(totals.passRate, 0.5)
  assert.equal(totals.billed, 2)
  assert(Math.abs(totals.costPerSuccess - 0.001617) < 1e-12)
  writeFileSync(file, json(example('unapproved-endpoint')))
  env.DEEPSEEK_BASE_URL = 'https://other.modelops.invalid/anthropic'
  const denied = invoke('preview')
  assert.equal(denied.reason, 'NO_ELIGIBLE_ROUTE')
  assert.equal(denied.confirm, null)
  assert.equal(calls().length, 2)
  console.log(
    json({ host: requiredHost, transport: 'offline fetch stub', serialized: calls(), totals }),
  )
} finally {
  process.chdir(original)
  rmSync(home, { recursive: true, force: true })
}
