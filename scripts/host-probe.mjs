import { strict as assert } from 'node:assert'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { writeFileSync } from 'node:fs'
import { createUserMessage, installModelSelection, selection } from './recording-adapter.mjs'
import { sameRoute } from '../src/events.mjs'
import { decide } from '../src/policy.mjs'

export const name = 'modelops-p0'
export const inject = ['agents', 'sessions', 'modelOps', 'modelOpsRecorder', 'agentDefaultModel']

async function probe(ctx) {
  await ctx.get('loader')?.await()
  const recorder = ctx.modelOpsRecorder
  const defaults = ctx.agentDefaultModel.currentSelection()
  const cancellations = new Map()
  const ids = new Map()
  recorder.onDispatch = ({ model, sessionId }) => {
    if (model === 'cancel') queueMicrotask(() => cancellations.get(sessionId)?.cancel({ kind: 'user' }))
  }
  async function once(runId, model, manual = false) {
    // Claim the task exactly once, even after a crash. No adoption or resumption.
    writeFileSync(join(process.env.HOME, runId + '.claim'), 'claimed', { flag: 'wx', mode: 0o600 })
    const sessionId = 'session-' + randomUUID()
    ids.set(runId, sessionId)
    const chosen = selection(model)
    const handle = await ctx.agents.create({
      sessionId,
      meta: { cwd: process.cwd() },
      agentOptions: chosen,
      setup(scope) {
        installModelSelection(scope)
      },
    })
    const { agent } = handle
    let binding
    try {
      await agent.whenIdle()
      if (!manual) {
        binding = ctx.modelOps.bind(agent.session, { source: 'p0', runId, planned: chosen })
        assert.throws(
          () => ctx.modelOps.bind(agent.session, { source: 'p0', runId, planned: chosen }),
          /bound/,
        )
      }
      cancellations.set(sessionId, agent)
      assert(sameRoute(chosen, agent.model.current()))
      agent.followup(
        createUserMessage({
          content: [{ type: 'text', text: 'fixture-only' }],
          source: { kind: 'user' },
        }),
      )
      await agent.whenIdle()
      await ctx.sessions.flush(agent.session)
      const sent = recorder.calls.filter((call) => call.sessionId === sessionId)
      assert.equal(sent.length, 1, 'Exactly one provider dispatch per run')
      assert(sameRoute(chosen, sent[0]), 'Dispatched route/effort mismatch')
      if (manual) return { manualPreserved: sameRoute(chosen, agent.model.current()) }
      const sample = binding.snapshot()
      assert.equal(sample.terminal, model === 'cancel' ? 'aborted' : 'completed')
      if (model !== 'cancel') {
        assert.equal(sample.attempts.length, 1)
        assert(sameRoute(sample.attempts[0].route, sent[0]), 'DSH header mismatch')
        assert.deepEqual(sample.gaps, [])
        assert.equal(sample.usage.outputTokens, 8)
      }
      // Identification here comes from the test adapter only, never inferred from the header.
      return { ...sample, backend: chosen }
    } finally {
      binding?.release()
      cancellations.delete(sessionId)
      await handle.dispose()
    }
  }
  const pair = await Promise.all([once('a', 'light'), once('b', 'strong')])
  assert.notEqual(pair[0].session, pair[1].session)
  const manual = await once('manual', 'manual', true)
  assert(manual.manualPreserved)
  const cancelled = await once('cancelled', 'cancel')
  await assert.rejects(once('cancelled', 'cancel'), { code: 'EEXIST' })
  const restored = await ctx.agents.resume({
    resumeSessionId: ids.get('cancelled'),
    agentOptions: selection('cancel'),
    setup(scope) {
      installModelSelection(scope)
    },
  })
  try {
    await restored.agent.whenIdle()
    assert(restored.agent.session.firstLiveSeq > 0)
    assert.throws(
      () => ctx.modelOps.bind(restored.agent.session, { source: 'p0', runId: 'resume' }),
      /fresh/,
    )
  } finally {
    await restored.dispose()
  }
  const rejected = decide({ requested: 'light', baseline: 'strong', allowed: [], registered: {} })
  assert.equal(rejected.action, 'abstain')
  assert.equal(rejected.reason, 'NO_ELIGIBLE_ROUTE')
  assert.deepEqual(ctx.agentDefaultModel.currentSelection(), defaults)
  assert.equal(recorder.calls.length, 4)
  return { pair, manual, cancelled, calls: recorder.calls.length, resumeRejected: true }
}

export function apply(ctx) {
  const exit = ctx.get('appExit')
  void probe(ctx).then(
    (result) => {
      writeFileSync(process.env.MODELOPS_RESULT, JSON.stringify(result), { mode: 0o600 })
      exit(0)
    },
    (err) => {
      console.error(err)
      exit(1)
    },
  )
}
