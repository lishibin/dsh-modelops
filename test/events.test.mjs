import { test } from 'node:test'
import assert from 'node:assert/strict'
import { capture, inspectLog } from '../src/events.mjs'
import { costUsd, tokens } from '../src/usage.mjs'
import { apply } from '../src/plugin.mjs'
import { decide } from '../src/policy.mjs'

const prices = {
  inputUsdPerMTokens: 1,
  cacheReadUsdPerMTokens: 0.2,
  cacheWriteUsdPerMTokens: 2,
  outputUsdPerMTokens: 10,
}
const usage = {
  inputTokens: 100,
  cacheReadTokens: 50,
  cacheWriteTokens: 5,
  outputTokens: 30,
  reasoningTokens: 25,
}
const route = { provider: 'p', model: 'm', reasoningEffort: 'low' }
const options = { sessionId: 'session-private', source: 'lab', runId: 'run-1', planned: route, prices }
const event = (seq, type, data = {}) => ({ seq, type, data, time: seq * 10 })
const stream = [{ type: 'chunk', time: 3, chunk: { type: 'usage', usage } }]
const header = (seq) =>
  event(seq, 'request/header', { header: { config: route, tools: [{ name: 'secret' }] } })
const end = (seq) => event(seq, 'turn/end', { reason: { kind: 'completed' } })
const msg = (seq) => event(seq, 'assistant/message', { usage, stream, message: { content: 'secret' } })

test('disjoint cost, no double counting reasoning or embedded stream', () => {
  assert.equal(costUsd(usage, prices), 420 / 1e6)
  assert.equal(tokens({ ...usage, totalTokens: 185 }).outputTokens, 30)
  for (const bad of [
    { ...usage, reasoningTokens: 31 },
    { ...usage, outputTokens: -1 },
    { ...usage, totalTokens: 184 },
    { ...usage, cacheReadTokens: '50' },
    null,
    {},
  ])
    assert.equal(tokens(bad), null)
  assert.equal(costUsd(usage, {}), null)
  assert.equal(costUsd(usage, { ...prices, outputUsdPerMTokens: -1 }), null)
})
test('request header is sparse; failed attempt, retry and settlement all accounted once', () => {
  const c = capture(options)
  const events = [
    event(0, 'turn/start'),
    event(1, 'step/start'),
    header(2),
    event(3, 'assistant/attempt', { stream }),
    event(4, 'llm/retry'),
    msg(5),
    event(6, 'step/end'),
    event(7, 'step/start'),
    msg(8),
    event(9, 'step/end'),
    end(10),
  ]
  for (const e of [...events, ...events]) c.push(e)
  const view = c.snapshot(prices)
  assert.deepEqual(view.gaps, [])
  assert.equal(view.usage.inputTokens, 300)
  assert.equal(view.attempts.length, 3)
  assert.equal(view.attempts[2].route.model, 'm')
  assert.equal(view.observedCostUsd, 1260 / 1e6)
  assert.equal(view.latencyMs, 100)
  assert.equal(new Set(view.attempts.map((a) => a.id)).size, 3)
  assert(!JSON.stringify(view).includes('secret'))
  assert(!JSON.stringify(view).includes('session-private'))
  assert.equal(view.backend, null)
  view.attempts[0].usage.inputTokens = 0
  assert.equal(c.snapshot().attempts[0].usage.inputTokens, 100)
})
test('missing usage, route mismatch, gaps and interrupted steps never receive a complete price', () => {
  const c = capture({ ...options, planned: { ...route, model: 'other' } })
  for (const e of [
    header(0),
    event(2, 'step/start'),
    event(3, 'assistant/attempt', { stream: [] }),
    msg(4),
  ])
    c.push(e)
  const snap = c.snapshot(prices)
  assert.equal(snap.observedCostUsd, null)
  for (const reason of ['SEQ_GAP', 'ROUTE_MISMATCH', 'OPEN_OR_INTERRUPTED', 'MISSING_USAGE'])
    assert(snap.gaps.includes(reason))
})
test('fork carries header, excludes parent charges, rejects missing cut and non-contiguous logs', () => {
  const lines = [
    { type: 'session', id: 'child', isSeeded: true },
    header(0),
    msg(1),
    event(2, 'session/end-seed', { inherited: true }),
    event(3, 'turn/start'),
    msg(4),
    end(5),
  ]
  const raw = (xs) => xs.map((x) => JSON.stringify(x)).join('\n')
  const out = inspectLog(raw(lines), options)
  assert.equal(out.attempts.length, 1)
  assert.equal(out.attempts[0].seq, 4)
  assert.equal(out.observedCostUsd, 420 / 1e6)
  assert.throws(() => inspectLog(raw(lines.slice(0, 3)), options), /boundary/)
  assert.throws(() => inspectLog(raw(lines.slice(0, -2).concat(end(7))), options), /contiguous/)
})
test('Cordis observes explicitly bound fresh sessions only, disposal stops observation', () => {
  let listener, service
  apply({
    on(type, cb) {
      assert.equal(type, 'session/event')
      listener = cb
    },
    provide(name, value) {
      assert.equal(name, 'modelOps')
      service = value
    },
  })
  const session = { id: 'test', header: {}, seq: 0, firstLiveSeq: 0 }
  const binding = service.bind(session, options)
  assert.throws(() => service.bind(session, options), /bound/)
  assert.throws(() => service.bind({ ...session }, { ...options, runId: 'run-1' }), /bound/)
  listener({}, header(0))
  listener(session, header(0))
  listener(session, msg(1))
  binding.release()
  binding.release()
  listener(session, msg(2))
  assert.equal(binding.snapshot().attempts.length, 1)
  assert.throws(() => service.bind(session, { ...options, runId: 'new' }), /fresh/)
  const busy = { ...session, id: 'busy' }
  listener(busy, event(0, 'turn/start'))
  assert.throws(() => service.bind(busy, options), /fresh/)
  assert.throws(() => service.bind({ ...session, firstLiveSeq: 3 }, options), /fresh/)
})
test('authorization, endpoint, capability and context checks apply equally to baseline', () => {
  const base = { ...route, backend: 'lab', revision: 'v1' }
  const request = {
    requested: 'light',
    allowed: ['light', 'strong'],
    routes: { light: base, strong: base },
    requirement: { tools: ['read'], modalities: ['text'], context: 4096 },
  }
  const allowed = {
    ...base,
    dataAllowed: true,
    authorized: true,
    context: 8192,
    tools: ['read'],
    modalities: ['text'],
  }
  assert.equal(decide({ ...request, manual: true }).action, 'keep')
  assert.equal(decide({ ...request, registered: { light: allowed } }).action, 'select')
  assert.equal(decide({ ...request, registered: { strong: allowed } }).action, 'fallback')
  assert.equal(decide({ ...request, active: false, registered: { light: allowed } }).action, 'abstain')
  for (const deny of [
    { authorized: false },
    { dataAllowed: undefined },
    { context: 1 },
    { tools: [] },
    { modalities: [] },
    { backend: 'other' },
    { revision: 'v2' },
    { provider: 'other' },
    { reasoningEffort: 'other' },
  ]) {
    const invalid = { ...allowed, ...deny }
    const outcome = decide({ ...request, registered: { light: invalid, strong: invalid } })
    assert.equal(outcome.reason, 'NO_ELIGIBLE_ROUTE')
    assert.equal(outcome.rejects.length, 2)
  }
})
