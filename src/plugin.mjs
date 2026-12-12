import { capture } from './events.mjs'
import { check } from './util.mjs'

export const name = 'dsh-modelops'
export const inject = ['sessions']

// No global task discovery, model hooks, providers, filesystem writes or network access.
// Only the owner of a fresh task binds a Session, before enqueuing its first input.
export function apply(ctx) {
  const bound = new WeakMap()
  const used = new WeakSet()
  const active = new Set()
  ctx.on('session/event', (session, event) => {
    if (event.type === 'turn/start' || event.type === 'user/message') used.add(session)
    const entry = bound.get(session)
    if (entry) entry.push(event)
  })
  ctx.provide('modelOps', {
    bind(session, { source, runId, planned }) {
      check(!bound.has(session) && !active.has(runId), 'Task or session already bound')
      check(
        !used.has(session) && session.firstLiveSeq === 0 && !session.header?.isSeeded,
        'Only fresh sessions are supported',
      )
      const tracker = capture({
        source,
        runId,
        sessionId: session.id,
        fromSeq: session.seq,
        firstSeq: session.seq,
        planned,
      })
      bound.set(session, tracker)
      used.add(session)
      active.add(runId)
      return {
        snapshot: tracker.snapshot,
        release() {
          if (bound.get(session) !== tracker) return
          bound.delete(session)
          active.delete(runId)
        },
      }
    },
  })
}
