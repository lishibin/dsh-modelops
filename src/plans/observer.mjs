import { check, count, hash } from '../util.mjs'
import { roundId, roles, slotId, verifyExecutionPlan } from './design.mjs'

// Observation only. The caller, not ModelOps, authorizes, starts, constrains
// and joins workers. Child order is the order of local activation starts.
export function bindPlan(ctx, bind, session, { source, manifest, runId, round = 0 }) {
  const { design, allocations } = verifyExecutionPlan(manifest)
  const allocation = allocations.find((a) => a.runId === runId)
  check(allocation && count(round), 'Unregistered allocation or rework')
  const spec = roles(allocation.arm)
  const id = roundId(runId, round)
  const startedAt = Date.now()
  const gaps = new Set(),
    handles = new Map(),
    activations = new Set(),
    listeners = []
  let released = false,
    inTurn = false,
    finished = false
  function observe(child, slot, activationId) {
    const planned = design.routes[spec[slot]]
    const binding = bind(child, { source, planned, runId: slotId(id, slot), strictReceipts: true })
    handles.set(child.id, { slot, activationId, binding, stopReason: null })
  }
  function relevant(info) {
    if (released || !info) return false
    if (info.parentSessionId === session.id) return true
    if (handles.has(info.parentSessionId)) gaps.add('NESTED_WORKER')
    return false
  }
  function start(info) {
    if (!relevant(info)) return
    if (!inTurn || finished) {
      gaps.add('OUTSIDE_TURN')
      return
    }
    const slot = 'worker' + handles.size
    if (
      !Object.hasOwn(spec, slot) ||
      info.provider !== 'spawn' ||
      info.local !== true ||
      typeof info.runId !== 'string' ||
      !info.runId ||
      handles.has(info.id) ||
      activations.has(info.runId)
    ) {
      gaps.add('UNEXPECTED_ACTIVATION')
      return
    }
    try {
      const child = ctx.get('agents')?.get(info.id)?.session
      check(child && child.id === info.id, 'Missing child session')
      observe(child, slot, hash(info.runId))
      activations.add(info.runId)
    } catch {
      gaps.add('UNBOUND_WORKER')
    }
  }
  function end(info) {
    if (!relevant(info)) return
    if (!inTurn || finished) gaps.add('OUTSIDE_TURN')
    const h = handles.get(info.id)
    if (
      !h ||
      h.slot === 'root' ||
      h.stopReason !== null ||
      typeof info.runId !== 'string' ||
      h.activationId !== hash(info.runId)
    ) {
      gaps.add('ACTIVATION_MISMATCH')
      return
    }
    h.stopReason = [
      'completed',
      'aborted',
      'error',
      'blocked',
      'max-tokens',
      'cancelled',
      'timeout',
    ].includes(info.stopReason)
      ? info.stopReason
      : 'unknown'
  }
  function release() {
    if (released) return
    released = true
    for (const off of listeners) off()
    for (const { binding } of handles.values()) binding.release()
    handles.clear()
    activations.clear()
  }
  observe(session, 'root', null)
  try {
    listeners.push(
      ctx.on('session/event', (owner, event) => {
        if (released || owner !== session) return
        if (event.type === 'turn/start') inTurn = true
        if (event.type === 'turn/end') {
          inTurn = false
          finished = true
          if ([...handles.values()].some((h) => h.slot !== 'root' && h.stopReason === null))
            gaps.add('UNJOINED_WORKER')
        }
      }),
    )
    listeners.push(ctx.on('subagent/start', start))
    listeners.push(ctx.on('subagent/end', end))
  } catch (error) {
    release()
    throw error
  }
  return {
    release,
    snapshot() {
      check(!released, 'Execution binding released')
      const flags = new Set(gaps)
      if (handles.size !== Object.keys(spec).length) flags.add('MISSING_SESSION')
      const sessions = Array.from(
        handles.values(),
        ({ slot, binding, activationId, stopReason }) => {
          if (slot !== 'root' && !stopReason) flags.add('PENDING_WORKER')
          return {
            slot,
            parentSession: slot === 'root' ? null : hash(session.id),
            activationId,
            stopReason,
            events: binding.snapshot(design.routes[spec[slot]].prices),
          }
        },
      )
      return {
        id,
        reworkOf: round ? roundId(runId, round - 1) : null,
        startedAt,
        gaps: [...flags].sort(),
        sessions,
      }
    },
  }
}
