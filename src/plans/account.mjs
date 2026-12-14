import { sameRoute } from '../events.mjs'
import { buckets, costUsd, sumTokens, tokens } from '../usage.mjs'
import { check, count, digest, fingerprint, id, money } from '../util.mjs'
import { slotId } from './design.mjs'

const near = (a, b) => money(a) && money(b) && Math.abs(a - b) <= 1e-12 * Math.max(1, a, b)
const same = (a, b) => fingerprint(a) === fingerprint(b)
// V2 snapshots have already normalized absent cache buckets to zero. An
// independent bill must state all four counters explicitly.
const counters = (v) => (buckets.every((k) => count(v?.[k + 'Tokens'])) ? tokens(v) : null)
const eventGaps = new Set([
  'MULTIPLE_TURNS',
  'NO_SETTLEMENT',
  'MISSING_USAGE',
  'NO_HEADER',
  'SEQ_GAP',
  'OPEN_OR_INTERRUPTED',
  'RETRY_GAP',
  'MISSING_SETTLEMENT',
  'MULTIPLE_ROUTES',
  'EVENT_CONFLICT',
  'MALFORMED_EVENT',
])
const verified = (actual, target) =>
  sameRoute(actual, target) &&
  actual.backend === target.backend &&
  actual.revision === target.revision &&
  actual.endpointSha256 === target.endpointSha256

// Only the per-session event stream is charged. The independent dispatch
// summary and any parent totals are cross-checks, never extra charges.
export function accountSession({
  slot,
  capture,
  receipt,
  root,
  round,
  route,
  gaps,
  identities,
  elapsed,
}) {
  const ev = capture?.events
  if (!ev || !receipt) gaps.add('MISSING_SESSION')
  if (!ev) return null
  const issues = new Set()
  id(ev.source, 'source alias')
  check(
    digest(ev.session) && Array.isArray(ev.attempts) && ev.attempts.length <= 10000,
    'Invalid session or attempts',
  )
  const claim = (key) => {
    if (identities.has(key)) issues.add('REUSED_IDENTITY')
    identities.add(key)
  }
  claim(ev.session)
  if (
    ev.version !== 1 ||
    ev.runId !== slotId(round, slot) ||
    receipt?.session !== ev.session ||
    !count(ev.fromSeq) ||
    !count(ev.nextSeq) ||
    ev.nextSeq <= ev.fromSeq
  )
    issues.add('SESSION_BINDING')
  if (!sameRoute(ev.planned, route) || !verified(receipt?.actual, route))
    issues.add('ROUTE_MISMATCH')
  if (slot === 'root') {
    if (
      capture.parentSession !== null ||
      capture.activationId !== null ||
      receipt?.activationId !== null ||
      capture.stopReason !== null
    )
      issues.add('ROOT_MISMATCH')
  } else {
    if (digest(capture.activationId)) claim(capture.activationId)
    if (
      !digest(root) ||
      capture.parentSession !== root ||
      !digest(capture.activationId) ||
      receipt?.activationId !== capture.activationId ||
      receipt?.readOnly !== true ||
      capture.stopReason !== ev.terminal
    )
      issues.add('WORKER_MISMATCH')
  }
  if (
    !Array.isArray(ev.gaps) ||
    ev.gaps.length ||
    !['completed', 'aborted', 'error', 'blocked', 'max-tokens'].includes(ev.terminal)
  )
    issues.add('SESSION_GAP')
  if (Array.isArray(ev.gaps)) for (const code of ev.gaps) if (eventGaps.has(code)) issues.add(code)
  if (!count(ev.latencyMs) || ev.latencyMs > elapsed) issues.add('SESSION_TIME')
  const unique = new Map()
  let prev = -1
  for (const a of ev.attempts) {
    if (
      !count(a?.seq) ||
      a.id !== fingerprint([ev.source, ev.session, a.seq]) ||
      a.seq < ev.fromSeq ||
      a.seq >= ev.nextSeq ||
      !['assistant/attempt', 'assistant/message'].includes(a.type)
    ) {
      issues.add('INVALID_SETTLEMENT')
      continue
    }
    if (unique.has(a.id)) {
      if (!same(a, unique.get(a.id))) issues.add('EVENT_CONFLICT')
      continue
    }
    if (a.seq <= prev) issues.add('SETTLEMENT_ORDER')
    prev = a.seq
    claim(a.id)
    if (!sameRoute(a.route, route)) issues.add('HEADER_MISMATCH')
    unique.set(a.id, a)
  }
  if (!count(ev.retries) || unique.size <= ev.retries || unique.size !== receipt?.dispatches)
    issues.add('DISPATCH_COUNT')
  const attempts = [...unique.values()].map((a) => ({
    id: a.id,
    seq: a.seq,
    type: a.type,
    usage: counters(a.usage),
  }))
  const usage = sumTokens(attempts.map((a) => a.usage))
  if (
    !usage ||
    !Object.values(usage).some(Boolean) ||
    !same(usage, counters(ev.usage)) ||
    !same(usage, counters(receipt?.usage))
  )
    issues.add('USAGE_MISMATCH')
  const estimate = costUsd(usage, route.prices)
  if (estimate === null) issues.add(route.prices === null ? 'MISSING_PRICE' : 'MISSING_USAGE')
  else if (!near(estimate, ev.observedCostUsd)) issues.add('COST_MISMATCH')
  for (const k of ['paidUsd', 'subscriptionUnits']) {
    if (receipt?.[k] != null && !money(receipt[k])) issues.add('INVALID_BILL')
  }
  for (const issue of issues) gaps.add(issue)
  return {
    slot,
    session: ev.session,
    activationId: digest(capture.activationId) ? capture.activationId : null,
    attempts,
    usage,
    costUsd: issues.size ? null : estimate,
    paidUsd: money(receipt?.paidUsd) ? receipt.paidUsd : null,
    subscriptionUnits: money(receipt?.subscriptionUnits) ? receipt.subscriptionUnits : null,
  }
}
