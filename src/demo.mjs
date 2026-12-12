import { selfCheck, fixtureTasks } from '../examples/invoice/checks.mjs'
import { check, fingerprint, hash } from './util.mjs'
import { arms, plan, KEY, DSH_VERSION, EVAL_VERSION } from './plan.mjs'
import { costUsd } from './usage.mjs'

export const scenarios = ['publishable', 'retain', 'insufficient', 'borderline']
const aliases = ['unit', 'fix', 'refactor']

// The verifier really runs on the bundled module variants. Model outcomes,
// token counts and timing are simulated; fixtures can never authorize activation.
export function fixture(scenario = 'publishable', groupCount = 12) {
  check(scenarios.includes(scenario), 'Unknown demo scenario')
  const cases = []
  for (const split of ['calibration', 'holdout']) {
    for (const [i, task] of fixtureTasks.entries()) {
      for (let g = 0; g < groupCount; g++) {
        const group = split[0] + '-' + aliases[i] + '-' + g
        for (const variant of ['a', 'b']) {
          const easy = i === 0 || (i === 1 && variant === 'a')
          cases.push({
            id: group + '-' + variant,
            task,
            group,
            split,
            files: easy ? 1 : 8,
            lines: easy ? 12 : 240,
          })
        }
      }
    }
  }
  const experimentId = 'invoice-' + scenario
  const routes = {}
  for (const arm of arms) {
    const rate = arm === 'strong' ? 10 : 1
    routes[arm] = {
      provider: 'local-fixture',
      model: arm,
      reasoningEffort: arm === 'strong' ? 'high' : 'low',
      backend: 'fixture-' + arm,
      revision: 'r1',
      benchmarkSha256: hash(experimentId + arm),
      prices: {
        inputUsdPerMTokens: rate,
        cacheReadUsdPerMTokens: rate / 4,
        cacheWriteUsdPerMTokens: rate,
        outputUsdPerMTokens: rate * 2,
      },
    }
  }
  const manifest = plan({
    version: 1,
    experimentId,
    project: 'invoice',
    snapshot: hash('invoice-example-v1'),
    verifierVersion: 'invoice-v1',
    pricingVersion: 'usd-v1',
    featureVersion: 'files-lines-v1',
    dshVersion: DSH_VERSION,
    evalVersion: EVAL_VERSION,
    kind: 'fixture',
    benchmark: 'invoice-suite',
    seed: 42,
    repeats: 1,
    expiresAt: '2099-01-01T00:00:00.000Z',
    routes,
    cases,
    tasks: Object.fromEntries(fixtureTasks.map((task, i) => [task, { weight: 1, critical: i === 2 }])),
    gates: {
      minPass: 0.94,
      nonInferiority: 0.03,
      criticalDrop: 0.01,
      minSavings: scenario === 'borderline' ? 0.215 : 0.1,
      maxP95Ms: 5000,
      minGroups: 6,
      confidence: 0.9,
      resamples: 1200,
    },
  })
  const checks = new Map(fixtureTasks.map((task) => [task, selfCheck(task)]))
  const assignments = new Map(manifest.allocations.map((a) => [KEY(a.caseId, a.trial, a.arm), a]))
  const exports = {}
  for (const arm of arms) {
    const r = routes[arm],
      rows = [],
      trials = []
    for (const [i, c] of cases.entries()) {
      if (
        scenario === 'insufficient' &&
        c.split === 'holdout' &&
        i === cases.length / 2 &&
        arm === 'light'
      )
        continue
      const a = assignments.get(KEY(c.id, 1, arm))
      const ok = arm === 'strong' || c.files === 1 || scenario === 'retain'
      const factor =
        scenario === 'borderline' && c.task === 'local-fix' && c.files === 1
          ? i % 4 === 0
            ? 0.3
            : 1.7
          : 1
      const tokens = {
        inputTokens: Math.round(8000 * factor),
        outputTokens: Math.round(1000 * factor),
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
      }
      const traceSha256 = hash(a.runId + '-trace'),
        latencyMs = arm === 'strong' ? 2400 : 900
      const metrics = {
        turns: 1,
        steps: 1,
        toolCalls: 0,
        toolResults: 0,
        toolSuccess: 0,
        toolSuccessRate: null,
        invalidToolCalls: 0,
        retries: 0,
        tokens,
        totalTokens: tokens.inputTokens + tokens.outputTokens,
        contextTokens: tokens.inputTokens,
        llmMs: latencyMs,
        toolMs: 0,
        ttftMs: 150,
        latencyMs,
        costUsd: costUsd(tokens, r.prices),
      }
      rows.push({
        caseId: c.id,
        trial: 1,
        status: 'completed',
        exitCode: 0,
        timedOut: false,
        traceSha256,
        metrics,
        grade: { taskSuccess: ok, toolSelectionAccuracy: null },
      })
      trials.push({
        caseId: c.id,
        trial: 1,
        traceSha256,
        runId: a.runId,
        checked: true,
        passed: ok,
        costComplete: true,
        wallMs: latencyMs + 100,
        actual: {
          provider: r.provider,
          model: r.model,
          reasoningEffort: r.reasoningEffort,
          backend: r.backend,
          revision: r.revision,
        },
      })
    }
    const run = {
      benchmark: 'invoice-suite',
      model: r.model,
      benchmarkSha256: r.benchmarkSha256,
      createdAt: 1800000000000,
      trials: 1,
      seed: 42,
      pricing: r.prices,
      tempRoot: 'fixture',
      cases: rows,
      caseInputs: cases.map((c) => ({ caseId: c.id, prompt: 'synthetic invoice case ' + c.id })),
      aggregate: null,
      grading: null,
    }
    const proof = {
      version: 1,
      manifestId: manifest.manifestId,
      verifierVersion: 'invoice-v1',
      arm,
      runDigest: fingerprint(run),
      controls: cases.map((c) => ({ caseId: c.id, ...checks.get(c.task) })),
      trials,
    }
    exports[arm] = { run, proof }
  }
  return { manifest, exports }
}
