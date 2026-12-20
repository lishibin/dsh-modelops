import { strict as assert } from 'node:assert'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { isolated, requiredHost, url } from './host-env.mjs'
import { setup, example, editAccess, catalog } from './runtime-data.mjs'
import { createProfile } from '../src/profile.mjs'
import { receipt } from '../src/dispatch.mjs'
import { activate, review, suspend } from '../src/control.mjs'
import { json, hash } from '../src/util.mjs'
import { DSH_VERSIONS } from '../src/plan.mjs'

const home = mkdtempSync(join(tmpdir(), 'modelops-auto-'))
const original = process.cwd()
try {
  const work = join(home, 'workspace')
  mkdirSync(work)
  const { env } = isolated(home)
  process.chdir(work)
  const { dir, study, version } = setup(home)
  createProfile(env.DSH_HOME)
  const patch = join(home, 'recorder.yml')
  env.MODELOPS_WIRE = join(home, 'calls.jsonl')
  writeFileSync(
    patch,
    '- insert:\n    - id: recorder\n      name: ' +
      JSON.stringify(url('scripts/recording-adapter.mjs')) +
      '\n',
  )
  const calls = () =>
    existsSync(env.MODELOPS_WIRE)
      ? readFileSync(env.MODELOPS_WIRE, 'utf8').trim().split('\n').map(JSON.parse)
      : []
  const file = join(work, 'task.json')
  const task = example()
  const write = () => writeFileSync(file, json(task))
  write()
  const invoke = (args, code = 0) => {
    const child = spawnSync(
      process.execPath,
      [env.DSH_TEST_BIN, 'modelops', '--patch', patch, ...args],
      {
        cwd: work,
        env,
        encoding: 'utf8',
        timeout: 45000,
        input: 'private-task-do-not-store',
      },
    )
    if (child.error) throw child.error
    assert.equal(child.status, code, (child.stderr + child.stdout).slice(-2200))
    return JSON.parse(child.stdout)
  }
  assert.deepEqual(invoke(['catalog', dir]), catalog())
  const other = DSH_VERSIONS.find((v) => v !== requiredHost)
  const mismatch = setup(join(home, 'other-host'), { connection: { dshVersion: other } })
  const denied = invoke(['preview', mismatch.dir, file])
  assert.equal(denied.reason, 'HOST_VERSION_MISMATCH')
  assert(!denied.confirm)
  assert.equal(calls().length, 0)
  const preview = () => invoke(['preview', dir, file])
  const fixed = review(study, dir, 'fixed-by-task')
  assert.equal(invoke(['shadow', dir, file, fixed.version]).disagreement, true)
  const first = preview()
  assert.equal(first.route, 'light')
  assert.equal(calls().length, 0)
  const run = (confirm, code = 0) => invoke(['run', dir, file, '--confirm', confirm], code)
  const result = run(first.confirm)
  assert.equal(result.ok, true)
  assert.equal(result.answer, 'modelops-fixture-response')
  assert.deepEqual(result.receipt, receipt(dir, task.runId))
  assert(!json(result.receipt).includes('private-task'))
  assert(!json(result.receipt).includes('fixture-response'))
  assert.equal(result.receipt.outcome, 'UNVERIFIED')
  assert.equal(result.receipt.summary.terminal, 'completed')
  assert.equal(result.receipt.summary.attempts.length, 1)
  assert.equal(result.receipt.summary.observedCostUsd, 0.00004875)
  assert.equal(result.receipt.summary.backend, null)
  assert.equal(run(first.confirm, 2).decision.reason, 'RUN_ALREADY_CLAIMED')
  task.runId = 'r-002'
  task.lines = 1000
  write()
  const second = preview()
  assert.equal(second.route, 'strong')
  const heavy = run(second.confirm)
  assert(heavy.ok)
  const observed = calls()
  assert.equal(observed.length, 2)
  for (const [index, item] of [result, heavy].entries()) {
    const { sessionId, ...selection } = observed[index]
    assert.equal(hash(sessionId), item.receipt.summary.session)
    assert.deepEqual(selection, item.receipt.decision.selection)
    assert.deepEqual(selection, item.receipt.summary.attempts[0].route)
  }
  task.runId = 'r-003'
  task.lines = 12
  write()
  editAccess(dir, (a) => {
    a.routes.light.authorized = false
  })
  const fallback = preview()
  assert.equal(fallback.action, 'fallback')
  assert.equal(fallback.route, 'strong')
  editAccess(dir, (a) => {
    a.allowedRoutes = []
  })
  assert.equal(run(fallback.confirm, 2).decision.reason, 'NO_ELIGIBLE_ROUTE')
  task.task = 'unseen'
  write()
  assert.equal(preview().reason, 'NO_ELIGIBLE_ROUTE')
  assert.equal(run(first.confirm, 2).decision.reason, 'NO_ELIGIBLE_ROUTE')
  suspend(dir)
  assert.equal(preview().reason, 'SUSPENDED')
  assert.equal(calls().length, 2)
  editAccess(dir, (a) => {
    a.allowedRoutes = ['light', 'strong']
    a.routes.light.authorized = true
  })
  activate(dir, version)
  env.MODELOPS_TOOL = join(home, 'effect.txt')
  Object.assign(task, example('r-tool'))
  write()
  const toolPlan = preview()
  const toolResult = run(toolPlan.confirm)
  assert.equal(toolResult.receipt.summary.attempts.length, 2)
  assert.equal(toolResult.receipt.summary.observedCostUsd, 0.00007275)
  assert.equal(calls().length, 4)
  assert.equal(run(toolPlan.confirm, 2).decision.reason, 'RUN_ALREADY_CLAIMED')
  assert.equal(readFileSync(env.MODELOPS_TOOL, 'utf8'), 'called\n')
  env.MODELOPS_STOP_TEST = dir
  task.runId = 'r-emergency'
  write()
  const emergency = preview()
  const stopped = run(emergency.confirm, 2)
  assert.equal(stopped.receipt.state, 'STOPPED')
  assert.equal(readFileSync(env.MODELOPS_TOOL, 'utf8'), 'called\ncalled\n')
  assert.equal(calls().length, 5)
  delete env.MODELOPS_TOOL
  delete env.MODELOPS_STOP_TEST
  editAccess(dir, (a) => {
    for (const arm of ['light', 'strong']) {
      a.routes[arm].provider = 'deepseek-official'
      a.routes[arm].model = arm === 'light' ? 'deepseek-flash' : 'deepseek-v4-pro'
    }
  })
  const official = invoke(['catalog', dir])
  for (const key of ['light', 'strong']) {
    assert.equal(official[key]?.provider, 'deepseek-official')
    assert.equal(official[key].endpointSha256, hash('https://api.deepseek.com/anthropic'))
    assert(official[key].context > 0 && official[key].modalities.includes('text'))
  }
  assert.equal(calls().length, 5)
  console.log(
    json({
      host: requiredHost,
      observed: observed.map((c) => c.model),
      duplicateCalls: 0,
      deniedCalls: 0,
      shadowCalls: 0,
      toolEffects: 2,
      postStopCalls: 0,
      officialCatalog: 'local metadata only',
      outcome: 'UNVERIFIED',
    }),
  )
} finally {
  process.chdir(original)
  rmSync(home, { recursive: true, force: true })
}
