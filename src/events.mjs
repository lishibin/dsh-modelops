import { hash, check, count, id, parse, fingerprint } from './util.mjs'
import { sumTokens, tokens, costUsd } from './usage.mjs'

export const validName = (s) =>
  typeof s === 'string' && /^[a-zA-Z0-9_.-][a-zA-Z0-9_./:@+-]{0,179}$/.test(s)
export function routeOf(config) {
  if (
    !validName(config?.provider) ||
    !validName(config?.model) ||
    (config.reasoningEffort != null && !validName(config.reasoningEffort))
  )
    return null
  return {
    provider: config.provider,
    model: config.model,
    reasoningEffort: config.reasoningEffort ?? null,
  }
}
export function sameRoute(a, b) {
  return Boolean(
    a &&
    b &&
    a.provider === b.provider &&
    a.model === b.model &&
    (a.reasoningEffort ?? null) === (b.reasoningEffort ?? null),
  )
}

function settledUsage(data) {
  if (data.usage !== undefined) return tokens(data.usage)
  if (!Array.isArray(data.stream)) return null
  const chunks = data.stream.filter((r) => r?.type === 'chunk' && r.chunk?.type === 'usage')
  // Multiple unlabelled counters might be snapshots rather than deltas.
  return chunks.length === 1 ? tokens(chunks[0].chunk.usage) : null
}

// Consume logical events only. Raw messages, tool calls and stream text never enter state.
export function capture({
  source,
  sessionId,
  runId,
  fromSeq = 0,
  firstSeq = 0,
  planned = null,
  strictReceipts = false,
}) {
  id(source, 'source')
  id(runId, 'runId')
  check(typeof sessionId === 'string' && sessionId.length > 0, 'Missing session ID')
  check(count(fromSeq) && count(firstSeq) && firstSeq <= fromSeq, 'Invalid event boundary')
  const session = hash(sessionId)
  const attempts = []
  const receipts = strictReceipts ? new Map() : null
  const issues = new Set()
  let route = null,
    next = firstSeq,
    terminal = null,
    retries = 0,
    started = 0,
    settled = 0
  let inStep = false,
    start,
    end
  function push(event) {
    if (!count(event?.seq) || typeof event.type !== 'string') {
      issues.add('MALFORMED_EVENT')
      return
    }
    if (receipts) {
      const data = event.data ?? {}
      const summary =
        event.type === 'request/header'
          ? routeOf(data.header?.config)
          : ['assistant/message', 'assistant/attempt'].includes(event.type)
            ? settledUsage(data)
            : event.type === 'turn/end'
              ? String(data.reason?.kind)
              : null
      const key = fingerprint([event.type, summary])
      if (event.seq < next && receipts.get(event.seq) !== key) issues.add('EVENT_CONFLICT')
      else receipts.set(event.seq, key)
    }
    if (event.seq < next) return // duplicate delivery, stable on source/session/seq
    if (event.seq !== next) issues.add('SEQ_GAP')
    next = event.seq + 1
    const d = event.data ?? {}
    if (event.type === 'request/header') route = routeOf(d.header?.config)
    if (event.seq < fromSeq) return
    if (event.type === 'turn/start') {
      if (++started > 1) issues.add('MULTIPLE_TURNS')
      terminal = null
      start ??= event.time
    }
    if (event.type === 'step/start') {
      if (inStep && !settled) issues.add('MISSING_SETTLEMENT')
      inStep = true
      settled = 0
    }
    if (event.type === 'llm/retry') retries++
    if (event.type === 'assistant/message' || event.type === 'assistant/attempt') {
      const usage = settledUsage(d)
      if (!usage) issues.add('MISSING_USAGE')
      if (!route) issues.add('NO_HEADER')
      if (planned && !sameRoute(planned, route)) issues.add('ROUTE_MISMATCH')
      attempts.push({
        id: fingerprint([source, session, event.seq]),
        seq: event.seq,
        type: event.type,
        route,
        usage,
      })
      settled++
    }
    if (event.type === 'step/end') {
      if (inStep && !settled) issues.add('MISSING_SETTLEMENT')
      inStep = false
    }
    if (event.type === 'turn/end') {
      const reason = d.reason?.kind
      terminal = [
        'completed',
        'error',
        'aborted',
        'blocked',
        'max-tokens',
        'interrupted',
        'forked',
      ].includes(reason)
        ? reason
        : 'unknown'
      end = event.time
    }
  }
  function snapshot(prices) {
    const flags = new Set(issues)
    if (!attempts.length) flags.add('NO_SETTLEMENT')
    if (!terminal || inStep || terminal === 'interrupted') flags.add('OPEN_OR_INTERRUPTED')
    if (retries && attempts.length <= retries) flags.add('RETRY_GAP')
    if (new Set(attempts.map((a) => fingerprint(a.route))).size > 1) flags.add('MULTIPLE_ROUTES')
    const usage = sumTokens(attempts.map((a) => a.usage))
    const cost = flags.size ? null : costUsd(usage, prices)
    return structuredClone({
      version: 1,
      source,
      session,
      runId,
      fromSeq,
      nextSeq: next,
      planned: routeOf(planned),
      backend: null,
      terminal,
      retries,
      attempts,
      usage,
      latencyMs: count(end - start) ? end - start : null,
      observedCostUsd: cost,
      gaps: [...flags].sort(),
    })
  }
  return { push, snapshot }
}

// A caller may supply the pinned DSH decoder for packed physical records.
export function inspectLog(text, options, decode = (row) => [row]) {
  const lines = text
    .replace(/^\uFEFF/u, '')
    .split(/\r?\n/)
    .filter((line) => line.trim())
  const header = parse(lines.shift())
  check(header.type === 'session' && typeof header.id === 'string', 'Missing DSH session header')
  const events = lines.flatMap((line) => decode(parse(line)))
  check(
    events.every((e, i) => e?.seq === i && e.data && typeof e.type === 'string'),
    'Not a contiguous logical DSH log. Decode packed records with the pinned host first.',
  )
  const cut = events.findLast((e) => e.type === 'session/end-seed' && e.data.inherited === true)
  if (header.isSeeded) check(cut, 'Missing fork boundary')
  const fromSeq = Math.max(options.fromSeq ?? 0, cut?.seq ?? 0)
  const tracker = capture({ ...options, sessionId: header.id, fromSeq })
  for (const e of events) tracker.push(e)
  return tracker.snapshot(options.prices)
}
