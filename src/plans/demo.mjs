import { fixtureTasks, selfCheck } from '../../examples/invoice/checks.mjs'
import { capture, routeOf } from '../events.mjs'
import { DSH_VERSION, EVAL_VERSION } from '../plan.mjs'
import { check, count, hash } from '../util.mjs'
import { executionPlan, roles, slotId } from './design.mjs'
import { runTemplate, planProofTemplate } from './templates.mjs'

export function planDesign(scenario = 'publishable', groupCount = 8) {
  check(['publishable', 'retain', 'insufficient'].includes(scenario), 'Unknown execution scenario')
  check(count(groupCount) && groupCount > 0 && groupCount <= 500, 'Invalid group count')
  const cases = []
  const tasks = fixtureTasks.slice(0, 2)
  for (const split of ['calibration', 'holdout']) {
    for (const task of tasks)
      for (let n = 0; n < groupCount; n++) {
        const group = split[0] + '-' + task + '-' + n
        for (const variant of ['small', 'large', 'coupled']) {
          const id = group + '-' + variant
          const small = variant === 'small'
          cases.push({
            id,
            task,
            group,
            split,
            files: small ? 2 : 10,
            lines: small ? 15 : 320,
            inputSha256: hash('fixture-input-' + id),
            parts: 2,
            coupled: variant === 'coupled',
            independentChecks: true,
            readOnlyWorkers: true,
            delegationAllowed: true,
          })
        }
      }
  }
  function route(model, rate) {
    return {
      provider: 'local-fixture',
      model,
      reasoningEffort: model === 'strong' ? 'high' : 'low',
      backend: 'fixture-' + model,
      revision: 'r1',
      benchmarkSha256: hash('benchmark-' + model),
      endpointSha256: hash('offline-' + model),
      prices: {
        inputUsdPerMTokens: rate,
        cacheReadUsdPerMTokens: rate / 4,
        cacheWriteUsdPerMTokens: rate,
        outputUsdPerMTokens: rate * 2,
      },
    }
  }
  return {
    version: 2,
    featureVersion: 'execution-v1',
    experimentId: 'plans-' + scenario,
    project: 'invoice',
    snapshot: hash('invoice-example-v1'),
    verifierVersion: 'invoice-v1',
    pricingVersion: 'usd-v1',
    dshVersion: DSH_VERSION,
    evalVersion: EVAL_VERSION,
    kind: 'fixture',
    benchmark: 'invoice-suite',
    repeats: 1,
    seed: 42,
    expiresAt: '2099-01-01T00:00:00.000Z',
    execution: {
      configurationSha256: hash('local-fixture-host'),
      splitSha256: hash('two-readonly-workers'),
      verifierSha256: hash('invoice-v1'),
      followUpMs: 60000,
    },
    incumbent: null,
    routes: { strong: route('strong', 10), light: route('light', 1) },
    cases,
    tasks: Object.fromEntries(tasks.map((task, i) => [task, { weight: i + 1, critical: i === 1 }])),
    gates: {
      minPass: 0.94,
      nonInferiority: 0.03,
      criticalDrop: 0.01,
      minSavings: 0.1,
      maxP95Ms: 5000,
      minGroups: 6,
      confidence: 0.9,
      resamples: 1600,
    },
  }
}

// Use the same event accumulator as the plugin. This is a synthetic test of
// accounting and selection, not a claim about any provider's performance.
function simulateSession(route, slot, round, start, c) {
  const sessionId = round + '-' + slot,
    worker = slot !== 'root'
  const tracker = capture({
    sessionId,
    source: 'fixture',
    runId: slotId(round, slot),
    planned: route,
  })
  let seq = 0
  const push = (type, data = {}, time = start) => tracker.push({ type, seq: seq++, data, time })
  push('turn/start')
  const n = worker ? 1 : c.team ? 2 : 1
  const jitter = Number(c.group.split('-').at(-1)) % 3
  for (let i = 0; i < n; i++) {
    push('step/start')
    push('request/header', { header: { config: routeOf(route) } })
    const inputTokens = (worker ? 500 : c.team ? 120 : c.files === 2 ? 100 : 1250) + jitter * 10
    push('assistant/message', {
      usage: { inputTokens, outputTokens: 40, cacheReadTokens: 80, cacheWriteTokens: 5 },
    })
    push('step/end')
  }
  push('turn/end', { reason: { kind: 'completed' } }, start + (worker ? 320 : 600))
  return tracker.snapshot(route.prices)
}

export function fillPlanProof(manifest, run, scenario) {
  const d = manifest.design
  const {
    snapshot,
    execution: { configurationSha256, splitSha256, verifierSha256 },
  } = d
  const proof = {
    ...planProofTemplate(manifest, run),
    snapshot,
    configurationSha256,
    splitSha256,
    verifierSha256,
  }
  const byId = new Map(d.cases.map((c) => [c.id, c]))
  const assignments = new Map(manifest.allocations.map((a) => [a.runId, a]))
  for (const control of proof.controls)
    Object.assign(control, selfCheck(byId.get(control.caseId).task))
  for (const [i, t] of proof.trials.entries()) {
    const a = assignments.get(t.runId),
      c = byId.get(a.caseId),
      spec = roles(a.arm)
    t.interventions = 0
    for (const [j, round] of t.rounds.entries()) {
      const r = run.trials[i].rounds[j]
      const passed = scenario === 'retain' || a.arm !== 'light' || c.files === 2
      round.checked = true
      round.outcome = passed ? 'pass' : 'fail'
      round.checkedAt = r.startedAt + (spec.worker1 ? 1050 : 720)
      round.costComplete = true
      for (const s of round.sessions) {
        const entry = r.sessions.find((v) => v.slot === s.slot)
        if (!entry) continue
        const { events, activationId } = entry
        const { backend, revision, endpointSha256, ...route } = d.routes[spec[s.slot]]
        Object.assign(s, {
          session: events.session,
          activationId,
          actual: { ...routeOf(route), backend, revision, endpointSha256 },
          dispatches: events.attempts.length,
          readOnly: s.slot !== 'root',
          usage: structuredClone(events.usage),
        })
      }
    }
    t.observedUntil = Math.max(
      t.rounds.at(-1).checkedAt,
      t.rounds[0].checkedAt + d.execution.followUpMs,
    )
  }
  return proof
}

export function planFixture(scenario = 'publishable', groupCount = 8) {
  return fixtureForDesign(planDesign(scenario, groupCount), scenario)
}

export function fixtureForDesign(design, scenario = 'publishable') {
  const manifest = executionPlan(design)
  const { design: d } = manifest
  const run = runTemplate(manifest)
  const byId = new Map(d.cases.map((c) => [c.id, c]))
  let removed = false
  for (const [i, t] of run.trials.entries()) {
    const { caseId, arm } = manifest.allocations[i]
    const c = byId.get(caseId),
      spec = roles(arm)
    const r = t.rounds[0]
    r.startedAt = 1_700_000_000_000 + i * 2000
    for (const s of r.sessions) {
      s.events = simulateSession(d.routes[spec[s.slot]], s.slot, r.id, r.startedAt, {
        ...c,
        team: Boolean(spec.worker1),
      })
      if (s.slot !== 'root') {
        s.parentSession = r.sessions[0].events.session
        s.activationId = hash('activation-' + s.events.session)
        s.stopReason = 'completed'
      }
    }
    if (scenario === 'insufficient' && !removed && c.split === 'holdout' && arm === 'teamLight') {
      r.sessions.pop()
      removed = true
    }
  }
  return { manifest, run, proof: fillPlanProof(manifest, run, scenario) }
}
