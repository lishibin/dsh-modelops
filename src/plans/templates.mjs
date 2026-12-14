import { check, count, fingerprint } from '../util.mjs'
import { roles, verifyExecutionPlan } from './design.mjs'

export function runTemplate(manifest, { offset = 0, limit } = {}) {
  const { manifestId, allocations, design } = verifyExecutionPlan(manifest)
  limit ??= allocations.length
  check(
    count(offset) && offset < allocations.length && count(limit) && limit > 0,
    'Invalid allocation offset or limit',
  )
  const inputs = new Map(design.cases.map((c) => [c.id, c.inputSha256]))
  return {
    version: 2,
    manifestId,
    trials: allocations.slice(offset, offset + limit).map(({ runId, caseId, arm }) => ({
      runId,
      inputSha256: inputs.get(caseId),
      rounds: [
        {
          id: runId,
          reworkOf: null,
          startedAt: null,
          gaps: [],
          sessions: Object.keys(roles(arm)).map((slot) => ({
            slot,
            parentSession: null,
            activationId: null,
            stopReason: null,
            events: null,
          })),
        },
      ],
    })),
  }
}

export function planProofTemplate(manifest, run) {
  const { manifestId, allocations, design } = verifyExecutionPlan(manifest)
  check(
    run.version === 2 && run.manifestId === manifestId && Array.isArray(run.trials),
    'Invalid batch',
  )
  const byRun = new Map(allocations.map((a) => [a.runId, a]))
  const cases = new Set()
  const trials = run.trials.map((t) => {
    const a = byRun.get(t.runId)
    check(a && Array.isArray(t.rounds), 'Unregistered allocation or invalid rounds')
    cases.add(a.caseId)
    return {
      runId: t.runId,
      observedUntil: null,
      interventions: null,
      humanMs: null,
      rounds: t.rounds.map((r) => ({
        id: r.id,
        checkedAt: null,
        checked: null,
        outcome: null,
        costComplete: null,
        sessions: Object.keys(roles(a.arm)).map((slot) => ({
          slot,
          session: null,
          activationId: null,
          actual: null,
          dispatches: null,
          readOnly: null,
          usage: null,
          paidUsd: null,
          subscriptionUnits: null,
        })),
      })),
    }
  })
  return {
    version: 2,
    manifestId,
    runDigest: fingerprint(run),
    verifierVersion: design.verifierVersion,
    // The verifier fills these from its independent records, never by
    // copying the expected environment or a model's own completion status.
    snapshot: null,
    configurationSha256: null,
    splitSha256: null,
    verifierSha256: null,
    controls: [...cases].map((caseId) => ({ caseId, positive: null, negative: null, noop: null })),
    trials,
  }
}
