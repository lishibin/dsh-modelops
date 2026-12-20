import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setup, example, catalog, editAccess } from '../scripts/runtime-data.mjs'
import {
  activate,
  review,
  initializeAccess,
  status,
  suspend,
  simulate,
  compareVersions,
  loadVersion,
} from '../src/control.mjs'
import { preview, runTask, receipt, shadow } from '../src/dispatch.mjs'
import { parseTask, estimateBudget, routeTask } from '../src/routing.mjs'
import { demo } from '../src/store.mjs'
import { acceptanceTemplate, importAcceptance, inspectReceipt, ledger } from '../src/ledger.mjs'
import { json, hash } from '../src/util.mjs'
import { DSH_VERSION, DSH_VERSIONS } from '../src/plan.mjs'
import pkg from '../package.json' with { type: 'json' }

function temp(t) {
  const home = mkdtempSync(join(tmpdir(), 'modelops-runtime-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  return home
}
function adapter() {
  const calls = []
  return {
    catalog,
    calls,
    async dispatch({ guard, selection, runId }) {
      guard(selection, true)
      guard(selection)
      calls.push(selection)
      return {
        answer: 'private assistant text',
        summary: {
          runId,
          terminal: 'completed',
          session: hash(runId),
          planned: selection,
          attempts: [{ route: selection }],
          gaps: [],
          observedCostUsd: 0.005,
        },
      }
    },
  }
}

test('review pins the host to its evidence and preserves the original policy format', (t) => {
  assert.equal(pkg.engines.dsh, '>=0.2.2-rc.5 <0.4.0-0')
  assert(DSH_VERSIONS.includes('0.3.0-rc.4'))
  for (const dshVersion of DSH_VERSIONS) {
    const { dir, version } = setup(temp(t), { connection: { dshVersion } })
    const policy = loadVersion(dir, version)
    assert.equal(policy.dshVersion, dshVersion === DSH_VERSION ? undefined : dshVersion)
    let requested
    const ok = preview(dir, example(), (_, expected) => {
      requested = expected
      return catalog()
    })
    assert.equal(requested, dshVersion)
    assert(ok.confirm)
    const denied = preview(dir, example(), () => {
      throw new Error('HOST_VERSION_MISMATCH')
    })
    assert.equal(denied.reason, 'HOST_VERSION_MISMATCH')
    assert(!denied.confirm)
  }
  assert.throws(() => setup(temp(t), { connection: { dshVersion: '0.3.0' } }), /Unsupported host/)
})

test('a fixture is preview-only even with a passing verdict and edited report', (t) => {
  const home = temp(t),
    study = join(home, 'demo'),
    dir = join(home, 'runtime')
  const { destination } = demo(study)
  initializeAccess(study, dir)
  writeFileSync(join(destination, 'policy.json'), json({ state: 'ACTIVE', activatable: true }))
  assert.throws(() => review(study, dir), /Fixture/)
  assert.equal(simulate(study, example()).executable, false)
  assert.equal(simulate(study, example()).requested, 'light')
  assert.equal(status(dir).state, 'INACTIVE')
})
test('task schema cannot carry a policy, message, manual override or malformed feature', () => {
  for (const bad of [
    { task: 'constructor' },
    { model: 'other' },
    { runId: '../bad' },
    { prompt: 'secret' },
    { files: -1 },
    { lines: 1.2 },
    { estimate: { inputTokens: 1, outputTokens: 1, secret: 1 } },
  ])
    assert.throws(() => parseTask({ ...example(), ...bad }))
  assert.equal(estimateBudget(example(), null, 0).warning, 'UNKNOWN_ESTIMATE')
})

test('review, explicit confirmation, task threshold, fixed fallback and budget warning', (t) => {
  const { dir, study } = setup(temp(t), { active: false })
  const { version } = review(study, dir)
  assert.equal(status(dir).state, 'INACTIVE')
  assert.throws(() => activate(dir, version.slice(0, 8)), /full/)
  activate(dir, version)
  const task = example()
  const light = preview(dir, task, catalog)
  assert.equal(light.route, 'light')
  assert.equal(light.budget.estimatedUsd, 0.01)
  assert.equal(light.budget.warning, 'BUDGET_WARNING')
  assert.equal(light.budget.hardLimit, false)
  assert.equal(preview(dir, { ...task, lines: 1000 }, catalog).route, 'strong')
  delete task.files
  assert.equal(preview(dir, task, catalog).source, 'FIXED_FALLBACK')
  assert.equal(preview(dir, task, catalog).route, 'strong')
  assert.equal(preview(dir, { ...task, task: 'unseen' }, catalog).source, 'UNKNOWN_TASK')
  editAccess(dir, (a) => {
    a.routes.light.authorized = false
  })
  assert.equal(preview(dir, task, catalog).route, 'strong')
  assert.throws(() => activate(dir, version), /changed/)
})
test('single model wins block dynamic activation but allow validated single-model policies', (t) => {
  const { dir, study } = setup(temp(t), { active: false, scenario: 'retain' })
  assert.throws(() => review(study, dir), /Dynamic routing/)
  activate(dir, review(study, dir, 'light').version)
  assert.equal(preview(dir, { ...example(), lines: 500 }, catalog).route, 'light')
  assert.equal(preview(dir, { ...example(), task: 'other' }, catalog).route, 'strong')
})
test('incomplete paired evidence can never authorize fixed or adaptive strategies', (t) => {
  const { dir, study } = setup(temp(t), { active: false, scenario: 'insufficient' })
  for (const strategy of ['calibrated-pair', 'fixed-by-task', 'light', 'strong'])
    assert.throws(() => review(study, dir, strategy), /Incomplete/)
})
test('confirmation pins the entire review including authority, immutable policy and scope', (t) => {
  const { dir, study } = setup(temp(t), { active: false })
  const { version } = review(study, dir)
  editAccess(dir, (a) => {
    a.warningUsd = 0.002
  })
  assert.throws(() => activate(dir, version), /changed/)
  const second = review(study, dir)
  writeFileSync(
    join(dir, 'versions', second.version + '.json'),
    json({ ...second, strategy: 'light' }),
  )
  assert.throws(() => activate(dir, second.version), /digest/)
  editAccess(dir, (a) => {
    a.workspace = hash('different')
  })
  assert.throws(() => review(study, dir), /Workspace/)
})
test('changing only pricing requires a new review and preserves old ledger and threshold', (t) => {
  const home = temp(t),
    { dir, study, design, version } = setup(home)
  const ledger = join(study, 'ledger')
  const read = () => readdirSync(ledger).map((f) => hash(readFileSync(join(ledger, f))))
  const before = read(),
    file = join(home, 'updated.json')
  design.pricingVersion = 'new-prices'
  design.routes.strong.prices.outputUsdPerMTokens = 40
  writeFileSync(file, json(design))
  editAccess(dir, (a) => {
    a.pricingVersion = design.pricingVersion
    a.routes.strong.prices = design.routes.strong.prices
  })
  assert.equal(preview(dir, example(), catalog).reason, 'STALE_EVIDENCE')
  const next = review(study, dir, 'calibrated-pair', file)
  assert.equal(next.review, 'reprice')
  assert.equal(next.threshold, loadVersion(dir, version).threshold)
  activate(dir, next.version)
  assert.equal(status(dir).state, 'ACTIVE')
  assert.deepEqual(read(), before)
  design.routes.light.backend = 'changed'
  writeFileSync(file, json(design))
  assert.equal(status(dir).state, 'STALE')
  assert.equal(preview(dir, example(), catalog).confirm, null)
})

test('authorization or capability restrictions apply to both arms and grant expansion cannot bypass approval', (t) => {
  const { dir, version } = setup(temp(t))
  const p = loadVersion(dir, version),
    task = example()
  for (const change of [
    { context: 1 },
    { efforts: [] },
    { modalities: [] },
    { endpointSha256: hash('elsewhere') },
    { backend: 'drift' },
    { revision: 'r2' },
    { model: 'wrong' },
  ]) {
    const facts = catalog()
    Object.assign(facts.light, change)
    assert.equal(routeTask(p, task, p.access, facts).route, 'strong')
    Object.assign(facts.strong, change)
    assert.equal(routeTask(p, task, p.access, facts).reason, 'NO_ELIGIBLE_ROUTE')
  }
  const current = structuredClone(p.access)
  for (const route of Object.values(current.routes)) route.tools.push('write')
  task.requirement.tools = ['write']
  assert.equal(routeTask(p, task, current, catalog()).action, 'abstain')
})
test('revoked baseline plus unavailable light never calls the provider, including unknown tasks', async (t) => {
  const { dir } = setup(temp(t)),
    host = adapter()
  editAccess(dir, (a) => {
    a.routes.strong.authorized = false
    a.routes.light.dataAllowed = false
  })
  for (const task of [example(), { ...example(), task: 'unseen' }]) {
    const r = await runTask(dir, task, hash('fake'), 'hidden', host)
    assert.equal(r.decision.reason, 'NO_ELIGIBLE_ROUTE')
    assert.equal(r.decision.confirm, null)
  }
  assert.equal(host.calls.length, 0)
  assert.deepEqual(readdirSync(join(dir, 'runs')), [])
})
test('run once, immutable receipts, completion is not acceptance and text is never copied', async (t) => {
  const { dir } = setup(temp(t)),
    host = adapter(),
    task = example()
  const { confirm } = preview(dir, task, catalog)
  await assert.rejects(
    runTask(dir, { ...task, lines: 500 }, confirm, 'hidden', host),
    /Preview changed/,
  )
  const results = await Promise.all(
    [1, 2].map(() => runTask(dir, task, confirm, 'private user text', host)),
  )
  assert.equal(results.filter((r) => r.ok).length, 1)
  assert.equal(host.calls.length, 1)
  const saved = receipt(dir, task.runId)
  assert.equal(saved.state, 'COMPLETED')
  assert.equal(saved.outcome, 'UNVERIFIED')
  assert.equal(saved.observedWarning, 'BUDGET_WARNING')
  assert.equal(preview(dir, task, catalog).reason, 'RUN_ALREADY_CLAIMED')
  for (const f of readdirSync(join(dir, 'runs')))
    assert.doesNotMatch(readFileSync(join(dir, 'runs', f), 'utf8'), /private|hidden/)
})

test('fail closed on mid-flight revocation, cancellation, stale evidence and ambiguous failure', async (t) => {
  const { dir } = setup(temp(t)),
    task = example()
  const run = (id, dispatch, signal) =>
    runTask(
      dir,
      { ...task, runId: id },
      preview(dir, { ...task, runId: id }, catalog).confirm,
      'hidden',
      { catalog, dispatch },
      signal,
    )
  const uncertain = await run('uncertain', ({ guard, selection }) => {
    guard(selection, true)
    throw new Error('sensitive upstream error')
  })
  assert.equal(uncertain.receipt.state, 'RECONCILE')
  assert.doesNotMatch(json(uncertain), /sensitive/)
  const ctl = new AbortController()
  const cancelled = await run(
    'cancelled',
    () => {
      ctl.abort()
      throw new Error('cancel')
    },
    ctl.signal,
  )
  assert.equal(cancelled.receipt.state, 'CANCELLED')
  const stopped = await run('revoked', ({ guard, selection }) => {
    guard(selection, true)
    editAccess(dir, (a) => {
      a.allowedRoutes = []
    })
    guard(selection)
  })
  assert.equal(stopped.receipt.state, 'STOPPED')
  editAccess(dir, (a) => {
    a.validUntil = '2000-01-01T00:00:00.000Z'
  })
  assert.equal(preview(dir, task, catalog).reason, 'EXPIRED')
  assert.equal(status(dir).state, 'STALE')
})
test('shadow, active changes, rollback and suspension distinguish new and already submitted tasks', async (t) => {
  const { dir, study, version } = setup(temp(t))
  const fixed = review(study, dir, 'fixed-by-task').version,
    task = example()
  assert(compareVersions(dir, version, fixed).changed.strategy)
  const diff = shadow(dir, task, catalog, fixed)
  assert(diff.disagreement && diff.calls === 0 && !diff.active.confirm && !diff.proposed.confirm)
  const { confirm } = preview(dir, task, catalog)
  const result = await runTask(dir, task, confirm, 'hidden', {
    catalog,
    dispatch: ({ guard, selection }) => {
      guard(selection, true)
      activate(dir, fixed)
      guard(selection)
      assert.equal(preview(dir, example('r-2'), catalog).route, 'strong')
      return {
        summary: {
          runId: task.runId,
          planned: selection,
          attempts: [{ route: selection }],
          terminal: 'completed',
        },
      }
    },
  })
  assert.equal(result.receipt.decision.version, version)
  assert(result.ok)
  activate(dir, version)
  assert.equal(preview(dir, example('r-2'), catalog).route, 'light')
  const second = example('r-2')
  const interrupted = await runTask(dir, second, preview(dir, second, catalog).confirm, 'hidden', {
    catalog,
    dispatch: ({ guard, selection }) => {
      guard(selection, true)
      suspend(dir)
      activate(dir, version)
      guard(selection)
    },
  })
  assert.equal(interrupted.receipt.state, 'STOPPED')
  suspend(dir)
  assert.equal(preview(dir, example('r-3'), catalog).reason, 'SUSPENDED')
})

test('independent acceptance binds session, verifier, actual endpoint, evidence and cost', async (t) => {
  const { dir } = setup(temp(t)),
    host = adapter()
  assert.equal(ledger(dir).total.passRate, null)
  const execute = async (name) => {
    const task = example(name)
    await runTask(dir, task, preview(dir, task, catalog).confirm, 'hidden', host)
    const template = acceptanceTemplate(dir, name)
    const { provider, model, backend, revision, endpointSha256 } = catalog().light
    return {
      ...template,
      checkSha256: hash(name + '-independent'),
      checked: true,
      passed: true,
      controls: { positive: true, negative: false, noop: false },
      costComplete: true,
      wallMs: 350,
      actual: { provider, model, backend, revision, endpointSha256, reasoningEffort: 'low' },
    }
  }
  const a = await execute('accepted')
  assert.equal(ledger(dir).total.unverified, 1)
  assert.equal(ledger(dir).total.costPerSuccess, null)
  for (const invalid of [
    { checked: false },
    { receiptSha256: hash('other') },
    { session: hash('other') },
    { actual: null },
    { actual: { ...a.actual, endpointSha256: hash('other') } },
    { controls: { positive: true, negative: false, noop: true } },
    { verifierVersion: 'other' },
    { text: 'secret' },
  ])
    assert.throws(() => importAcceptance(dir, { ...a, ...invalid }))
  assert.equal(importAcceptance(dir, a).duplicate, false)
  assert.equal(importAcceptance(dir, a).duplicate, true)
  assert.throws(() => importAcceptance(dir, { ...a, passed: false }), /Conflicting/)
  assert.equal(inspectReceipt(dir, 'accepted').outcome, 'PASS')
  const b = await execute('failed-test')
  assert.throws(() => importAcceptance(dir, { ...a, runId: 'failed-test' }), /bound/)
  importAcceptance(dir, { ...b, passed: false, wallMs: 820 })
  const r = ledger(dir)
  assert.equal(r.total.passed, 1)
  assert.equal(r.total.passRate, 0.5)
  assert.equal(r.total.billed, 2)
  assert.equal(r.total.p95Ms, 820)
  assert.equal(r.total.costPerSuccess, 0.01)
  assert.equal(r.groups.length, 1)
  const c = await execute('partial-cost')
  importAcceptance(dir, { ...c, costComplete: false, actual: null })
  assert.equal(ledger(dir).total.costPerSuccess, null)
})

test('missing receipt is pending reconciliation, never replayed or charged as zero', async (t) => {
  const { dir } = setup(temp(t)),
    host = adapter(),
    task = example()
  const { confirm } = preview(dir, task, catalog)
  await runTask(dir, task, confirm, 'secret', host)
  rmSync(join(dir, 'runs', hash(task.runId) + '.receipt.json'))
  assert.equal(inspectReceipt(dir, task.runId).state, 'PENDING_RECONCILIATION')
  assert.equal(preview(dir, task, catalog).reason, 'RUN_ALREADY_CLAIMED')
  assert.equal(ledger(dir).total.assigned, 1)
  assert.equal(ledger(dir).total.unverified, 1)
  assert.equal(ledger(dir).total.costPerSuccess, null)
})

test('active endpoint binding cannot be replaced by editing permissions without new evidence', (t) => {
  const { dir, study } = setup(temp(t))
  editAccess(dir, (a) => {
    a.routes.light.endpointSha256 = hash('other')
  })
  assert.equal(preview(dir, example(), catalog).reason, 'STALE_EVIDENCE')
  assert.throws(() => review(study, dir), /Access and design differ/)
})
