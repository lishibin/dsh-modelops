import { check, count, digest, fingerprint, record } from '../util.mjs'
import { roles, roundId, verifyExecutionPlan } from './design.mjs'
import { accountSession } from './account.mjs'

const outcomes = ['pass', 'fail', 'error', 'timeout', 'cancelled', 'blocked']
const observationGaps = new Set([
  'OUTSIDE_TURN',
  'UNJOINED_WORKER',
  'NESTED_WORKER',
  'UNEXPECTED_ACTIVATION',
  'UNBOUND_WORKER',
  'ACTIVATION_MISMATCH',
  'MISSING_SESSION',
  'PENDING_WORKER',
])
const present = (items, key) =>
  items.length && items.every((item) => item[key] !== null)
    ? items.reduce((s, item) => s + item[key], 0)
    : null

function index(items, key) {
  check(Array.isArray(items), 'Expected evidence list')
  const map = new Map()
  for (const item of items) {
    check(
      record(item) && typeof item[key] === 'string' && !map.has(item[key]),
      'Invalid or duplicate evidence key',
    )
    map.set(item[key], item)
  }
  return map
}

// Use the same identity for a replay with byte-equivalent redeliveries.
// Differing events at the same sequence remain visible to accountSession.
function canonicalRound(round) {
  check(Array.isArray(round?.sessions), 'Invalid round sessions')
  const sessions = round.sessions.map((s) => {
    const attempts = s?.events?.attempts
    if (!Array.isArray(attempts) || attempts.length < 2) return s
    const distinct = new Map(attempts.map((a) => [fingerprint(a), a]))
    return distinct.size === attempts.length
      ? s
      : { ...s, events: { ...s.events, attempts: [...distinct.values()] } }
  })
  return { ...round, sessions }
}

function normalize({ manifest, assignment, trial, proof, control, c, protocol, now }) {
  const { design: d, registeredAt } = manifest
  const { runId, arm } = assignment
  const gaps = new Set(),
    identities = new Set(),
    sessions = [],
    rounds = []
  const spec = roles(arm)
  const slots = Object.keys(spec)
  const ok = control?.positive === true && control.negative === false && control.noop === false
  if (!ok) gaps.add('CONTROL_FAILURE')
  if (!protocol) gaps.add('PROTOCOL_MISMATCH')
  if (trial.inputSha256 !== c.inputSha256) gaps.add('INPUT_MISMATCH')
  if (!count(proof?.interventions) || (proof?.humanMs != null && !count(proof.humanMs)))
    gaps.add('INTERVENTIONS_UNKNOWN')
  check(Array.isArray(trial.rounds) && trial.rounds.length <= 100, 'Invalid round list')
  if (
    !trial.rounds.length ||
    !Array.isArray(proof?.rounds) ||
    proof.rounds.length !== trial.rounds.length
  )
    gaps.add('ROUND_COUNT')
  let prev = registeredAt
  const canonical = trial.rounds.map(canonicalRound)
  for (const [i, r] of canonical.entries()) {
    const rid = roundId(runId, i),
      p = proof?.rounds?.[i]
    if (r.id !== rid || r.reworkOf !== (i ? roundId(runId, i - 1) : null) || p?.id !== rid)
      gaps.add('REWORK_CHAIN')
    if (!Array.isArray(r.gaps) || r.gaps.length) gaps.add('OBSERVATION_GAP')
    if (Array.isArray(r.gaps))
      for (const code of r.gaps) if (observationGaps.has(code)) gaps.add(code)
    if (p?.costComplete !== true) gaps.add('UNCONFIRMED_BILL')
    const start = r.startedAt,
      end = p?.checkedAt
    if (
      i &&
      count(rounds[0].checkedAt) &&
      (d.execution.followUpMs === 0 || start > rounds[0].checkedAt + d.execution.followUpMs)
    )
      gaps.add('REWORK_OUTSIDE_WINDOW')
    const timing =
      count(start) &&
      count(end) &&
      start >= prev &&
      end >= start &&
      end <= now &&
      end < Date.parse(d.expiresAt)
    if (!timing) gaps.add('INVALID_TIME')
    prev = timing ? end : Infinity
    const observed = index(r.sessions, 'slot')
    const dispatched = index(p?.sessions ?? [], 'slot')
    for (const group of [observed, dispatched]) {
      if (group.size !== slots.length || slots.some((slot) => !group.has(slot)))
        gaps.add('SESSION_COUNT')
    }
    const root = observed.get('root')?.events
    for (const slot of slots) {
      const route = spec[slot]
      const bill = accountSession({
        slot,
        capture: observed.get(slot),
        receipt: dispatched.get(slot),
        root: root?.session,
        round: rid,
        route: d.routes[route],
        gaps,
        identities,
        elapsed: timing ? end - start : 0,
      })
      if (bill)
        sessions.push({
          ...bill,
          round: i,
          route,
          role: slot === 'root' ? (slots.length === 1 ? 'solo' : 'coordinator') : 'worker',
        })
    }
    let outcome = 'unknown'
    if (
      p?.checked === true &&
      outcomes.includes(p.outcome) &&
      ok &&
      protocol &&
      trial.inputSha256 === c.inputSha256 &&
      p.id === rid
    )
      outcome = p.outcome
    else gaps.add('UNVERIFIED_OUTCOME')
    if (['pass', 'fail'].includes(outcome) && root?.terminal !== 'completed') {
      gaps.add('ROOT_TERMINAL')
      outcome = 'unknown'
    }
    rounds.push({
      id: rid,
      digest: fingerprint([r, p ?? null]),
      outcome,
      startedAt: timing ? start : null,
      checkedAt: timing ? end : null,
    })
  }
  const first = rounds[0],
    last = rounds.at(-1)
  const until = proof?.observedUntil
  const validEnd =
    count(until) &&
    count(last?.checkedAt) &&
    until >= last.checkedAt &&
    until <= now &&
    until < Date.parse(d.expiresAt)
  if (!validEnd) gaps.add('INVALID_FOLLOW_UP')
  else if (until < first.checkedAt + d.execution.followUpMs) gaps.add('FOLLOW_UP_PENDING')
  const all = present(sessions, 'costUsd')
  if (all === null) gaps.add('INCOMPLETE_BILL')
  const outcome = last?.outcome ?? 'unknown'
  const nCalls = (list) => list.reduce((s, b) => s + b.attempts.length, 0)
  return {
    ...assignment,
    observedUntil: validEnd ? until : null,
    rawPass: Array.isArray(proof?.rounds) ? proof.rounds.at(-1)?.outcome === 'pass' : null,
    outcome,
    firstPass: first?.outcome === 'pass',
    reworks: Math.max(0, rounds.length - 1),
    interventions: count(proof?.interventions) ? proof.interventions : null,
    humanMs: count(proof?.humanMs) ? proof.humanMs : null,
    wallMs:
      count(first?.startedAt) && count(last.checkedAt) ? last.checkedAt - first.startedAt : null,
    attempts: nCalls(sessions),
    strongAttempts: nCalls(sessions.filter((s) => s.route === 'strong')),
    knownUsd: gaps.has('REUSED_IDENTITY') ? 0 : sessions.reduce((s, v) => s + (v.costUsd ?? 0), 0),
    costUsd: gaps.size ? null : all,
    reportedCostUsd: gaps.size ? null : present(sessions, 'paidUsd'),
    subscriptionUnits: gaps.size ? null : present(sessions, 'subscriptionUnits'),
    rounds,
    sessions,
    gaps: [...gaps].sort(),
    evidenceDigest: fingerprint([
      { ...trial, rounds: canonical },
      proof ?? null,
      control ?? null,
      protocol,
    ]),
  }
}

// Authenticate the association between files, never execute their contents.
// The verifier and the host that generated the files are trusted inputs.
export function importExecutionBatch(value, run, proof, { now = Date.now() } = {}) {
  const manifest = verifyExecutionPlan(value)
  const { manifestId, design: d, allocations } = manifest
  check(
    count(now) &&
      run?.version === 2 &&
      run.manifestId === manifestId &&
      proof?.version === 2 &&
      proof.manifestId === manifestId &&
      proof.runDigest === fingerprint(run) &&
      proof.verifierVersion === d.verifierVersion,
    'Proof does not match this experiment, batch or verifier',
  )
  const protocol =
    proof.snapshot === d.snapshot &&
    ['configurationSha256', 'splitSha256', 'verifierSha256'].every(
      (k) => proof[k] === d.execution[k],
    )
  const cases = new Map(d.cases.map((c) => [c.id, c]))
  const assignments = new Map(allocations.map((a) => [a.runId, a]))
  const controls = index(proof.controls, 'caseId'),
    receipts = index(proof.trials, 'runId'),
    trials = index(run.trials, 'runId')
  const rows = [],
    quarantined = []
  for (const [runId, trial] of trials) {
    const assignment = assignments.get(runId)
    if (!assignment) {
      quarantined.push(fingerprint(trial))
      continue
    }
    const { caseId } = assignment
    rows.push(
      normalize({
        manifest,
        assignment,
        trial,
        proof: receipts.get(runId),
        control: controls.get(caseId),
        c: cases.get(caseId),
        protocol,
        now,
      }),
    )
  }
  for (const [runId, p] of receipts) if (!trials.has(runId)) quarantined.push(fingerprint(p))
  for (const [caseId, control] of controls)
    if (!cases.has(caseId)) quarantined.push(fingerprint(control))
  return { version: 2, manifestId, rows, quarantined }
}

// A pending observation can be extended with the exact earlier history.
// A conflicting correction, earlier rework or divergent extension is never
// resolved by the order in which content-addressed batches happen to load.
function extendsPending(old, next) {
  if (
    old.gaps.length !== 1 ||
    old.gaps[0] !== 'FOLLOW_UP_PENDING' ||
    next.observedUntil <= old.observedUntil ||
    next.interventions < old.interventions ||
    (old.humanMs !== null && (next.humanMs === null || next.humanMs < old.humanMs))
  )
    return false
  return (
    old.rounds.every((r, i) => next.rounds[i]?.digest === r.digest) &&
    next.rounds.slice(old.rounds.length).every((r) => r.startedAt >= old.observedUntil)
  )
}

export function reconcileExecution(value, batches) {
  const { allocations, manifestId } = verifyExecutionPlan(value)
  const expected = new Map(allocations.map((a) => [a.runId, a]))
  const candidates = new Map(),
    conflicts = new Set(),
    extra = new Set(),
    owners = new Map()
  for (const b of batches) {
    check(b.manifestId === manifestId && b.version === 2, 'Foreign execution batch')
    for (const key of b.quarantined) {
      check(digest(key), 'Invalid quarantine key')
      extra.add(key)
    }
    for (const row of b.rows) {
      const a = expected.get(row.runId)
      check(
        a &&
          a.arm === row.arm &&
          a.caseId === row.caseId &&
          a.trial === row.trial &&
          digest(row.evidenceDigest),
        'Ledger assignment mismatch',
      )
      if (!candidates.has(row.runId)) candidates.set(row.runId, new Map())
      candidates.get(row.runId).set(fingerprint(row), row)
      for (const s of row.sessions) {
        for (const key of [s.session, s.activationId, ...s.attempts.map((t) => t.id)].filter(
          Boolean,
        )) {
          if (owners.has(key) && owners.get(key) !== row.runId) {
            conflicts.add(owners.get(key))
            conflicts.add(row.runId)
          }
          owners.set(key, row.runId)
        }
      }
    }
  }
  const rows = allocations.map((a) => {
    const history = [...(candidates.get(a.runId)?.values() ?? [])].sort(
      (x, y) => x.observedUntil - y.observedUntil,
    )
    if (history.some((r, i) => i > 0 && !extendsPending(history[i - 1], r))) conflicts.add(a.runId)
    if (history.length && !conflicts.has(a.runId)) return history.at(-1)
    return {
      ...a,
      outcome: 'unknown',
      rawPass: null,
      firstPass: null,
      reworks: null,
      interventions: null,
      humanMs: null,
      wallMs: null,
      attempts: 0,
      strongAttempts: 0,
      costUsd: null,
      knownUsd: 0,
      reportedCostUsd: null,
      subscriptionUnits: null,
      rounds: [],
      sessions: [],
      gaps: [history.length ? 'CONFLICT' : 'MISSING'],
    }
  })
  // Compare initial starts in registered order. Batches can arrive in any
  // order, and rework on another session need not block the next arm.
  let previous = null
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]
    const start = row.rounds[0]?.startedAt
    if (!count(start)) continue
    if (
      previous &&
      previous.caseId === row.caseId &&
      previous.trial === row.trial &&
      previous.rounds[0].startedAt > start
    ) {
      rows[i] = {
        ...row,
        costUsd: null,
        reportedCostUsd: null,
        subscriptionUnits: null,
        gaps: [...row.gaps, 'ORDER_MISMATCH'].sort(),
      }
    } else previous = row
  }
  return { rows, quarantined: extra.size, conflicts: conflicts.size }
}
