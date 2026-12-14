import { test } from 'node:test'
import assert from 'node:assert/strict'
import { apply } from '../src/plugin.mjs'
import { executionPlan, slotId } from '../src/index.mjs'
import { planDesign } from '../src/plans/demo.mjs'
import { hash } from '../src/util.mjs'

function setup() {
  const registry = new Map(),
    listeners = new Map()
  const ctx = {
    on(name, fn) {
      if (!listeners.has(name)) listeners.set(name, new Set())
      listeners.get(name).add(fn)
      return () => listeners.get(name).delete(fn)
    },
    get: (key) => (key === 'agents' ? registry : null),
    provide(name, value) {
      this[name] = value
    },
  }
  apply(ctx)
  function emit(name, ...args) {
    for (const fn of listeners.get(name) ?? []) fn(...args)
  }
  function create(id) {
    const session = { id, firstLiveSeq: 0, seq: 0 }
    registry.set(id, { session })
    return session
  }
  const push = (session, type, data = {}) => {
    const event = { type, seq: session.seq++, time: session.seq, data }
    emit('session/event', session, event)
    return event
  }
  const d = planDesign('publishable', 1)
  d.cases = d.cases.slice(0, 1)
  const manifest = executionPlan(d)
  const allocation = (arm) => manifest.allocations.find((a) => a.arm === arm).runId
  const root = create('private-root-session')
  function bind(session = root, arm = 'teamLight', round = 0) {
    return ctx.modelOps.bindPlan(session, {
      source: 'probe',
      manifest,
      runId: allocation(arm),
      round,
    })
  }
  function finish(session, route = 'strong') {
    push(session, 'step/start')
    push(session, 'request/header', { header: { config: d.routes[route] } })
    const e = push(session, 'assistant/message', {
      usage: { inputTokens: 5, outputTokens: 6 },
      text: 'private text',
    })
    push(session, 'step/end')
    push(session, 'turn/end', { reason: { kind: 'completed' } })
    return e
  }
  const info = (id, parentSessionId = root.id) => ({
    id,
    parentSessionId,
    provider: 'spawn',
    local: true,
    runId: 'private-' + id,
  })
  return { ctx, listeners, emit, create, root, push, bind, finish, info, allocation }
}

test('explicit observer binds only fresh direct children, correlates reverse completion and cleans up', () => {
  const f = setup()
  assert.equal(f.listeners.size, 1)
  const binding = f.bind()
  assert.throws(() => f.bind(f.create('unrelated-root')), /bound/)
  f.push(f.root, 'turn/start')
  const a = f.create('first'),
    b = f.create('second')
  f.emit('subagent/start', f.info('another', 'unrelated'))
  f.emit('subagent/start', f.info(a.id))
  f.emit('subagent/start', f.info(b.id))
  assert(binding.snapshot().gaps.includes('PENDING_WORKER'))
  for (const worker of [b, a]) {
    f.push(worker, 'turn/start')
    f.finish(worker, 'light')
    f.emit('subagent/end', {
      ...f.info(worker.id),
      stopReason: 'completed',
      lastAssistantMessage: 'private text',
    })
  }
  f.finish(f.root)
  const round = binding.snapshot()
  assert.deepEqual(round.gaps, [])
  assert.equal(round.sessions.length, 3)
  assert.equal(round.sessions[1].events.runId, slotId(round.id, 'worker1'))
  assert.equal(round.sessions[2].parentSession, hash(f.root.id))
  assert.equal(round.sessions[2].activationId, hash('private-second'))
  assert(!JSON.stringify(round).includes('private'))
  assert(round.sessions.every((s) => s.events.gaps.length === 0))
  binding.release()
  binding.release()
  assert.throws(() => binding.snapshot(), /released/)
  assert.equal(f.listeners.get('session/event').size, 1)
  assert.equal(f.listeners.get('subagent/start').size, 0)
  assert.equal(f.listeners.get('subagent/end').size, 0)
  assert.throws(() => f.bind(f.root), /fresh/)
  assert.throws(() => f.bind(b), /fresh/)
})

test('nested, unjoined, foreign and late activations cannot masquerade as valid local workers', () => {
  const f = setup()
  const binding = f.bind()
  f.push(f.root, 'turn/start')
  const worker = f.create('first')
  f.emit('subagent/start', f.info('absent'))
  f.emit('subagent/start', { ...f.info('outside'), local: false })
  f.emit('subagent/start', f.info(worker.id))
  f.emit('subagent/start', f.info('nested', worker.id))
  f.emit('subagent/end', { ...f.info(worker.id), runId: 'wrong', stopReason: 'completed' })
  f.finish(f.root)
  f.emit('subagent/end', { ...f.info(worker.id), stopReason: 'completed' })
  f.emit('subagent/start', f.info('late'))
  const r = binding.snapshot()
  for (const flag of [
    'NESTED_WORKER',
    'UNBOUND_WORKER',
    'UNEXPECTED_ACTIVATION',
    'OUTSIDE_TURN',
    'UNJOINED_WORKER',
    'ACTIVATION_MISMATCH',
    'MISSING_SESSION',
  ])
    assert(r.gaps.includes(flag), flag)
  assert.equal(r.sessions.length, 2)
  binding.release()
})

test('strict capture catches changed settlement redelivery while ordinary messages remain private', () => {
  const f = setup()
  const b = f.bind(f.root, 'strong', 1)
  f.push(f.root, 'turn/start')
  const e = f.finish(f.root)
  f.emit('session/event', f.root, e)
  const r = b.snapshot()
  assert.equal(r.reworkOf, f.allocation('strong'))
  assert.equal(r.sessions[0].events.attempts.length, 1)
  assert.deepEqual(r.sessions[0].events.gaps, [])
  e.data.usage.inputTokens++
  f.emit('session/event', f.root, e)
  const events = b.snapshot().sessions[0].events
  assert.deepEqual(events.gaps, ['EVENT_CONFLICT'])
  assert.equal(events.observedCostUsd, null)
  b.release()
})
