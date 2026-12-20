// Test-only Cordis plugin. Both models are deterministic local generators.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import {
  Recorder,
  createUserMessage,
  installModelSelection,
  provider,
  selection,
} from './recording-adapter.mjs'
import { sameRoute } from '../src/events.mjs'
import { sumTokens } from '../src/usage.mjs'
import { hash } from '../src/util.mjs'
import { executionPlan, roles } from '../src/plans/design.mjs'
import { planDesign } from '../src/plans/demo.mjs'
import { planProofTemplate } from '../src/plans/templates.mjs'
import { importExecutionBatch } from '../src/plans/evidence.mjs'
import { analyzePlans } from '../src/plans/analysis.mjs'
import { selfCheck } from '../examples/invoice/checks.mjs'

assert(process.env.MODELOPS_ROLE_RECEIPT, 'Use plans-smoke.mjs in a disposable DSH profile')
const host = createRequire(process.env.DSH_TEST_BIN)
const { defineTool } = await import(pathToFileURL(host.resolve('@deepseek-ai/dsh-tools')).href)
export const name = 'modelops-offline-role-probe'
export const inject = ['agents', 'sessions', 'modelOps', 'subagents', 'llm', 'tools']
const toolName = 'modelops_fixture_join'

class Adapter extends Recorder {
  async *stream(options) {
    const { sessionId, model, provider, reasoningEffort } = options
    const task = this.task
    assert(task && (sessionId === task.id || task.children.has(sessionId)))
    assert(sameRoute(options, selection(sessionId === task.id ? task.parent : task.worker)))
    assert(this.calls.length < 13, 'Unexpected call')
    if (sessionId !== task.id || !task.worker || task.requested || task.late) {
      yield* super.stream(options)
      return
    }
    task.requested = true
    this.calls.push({ sessionId, model, provider, reasoningEffort })
    const block = { type: 'tool-call', id: 'call_join', name: toolName, arguments: '{}' }
    yield { type: 'block-start', index: 0, blockType: block.type }
    yield {
      type: 'tool-call-delta',
      index: 0,
      id: block.id,
      name: block.name,
      argumentsDelta: '{}',
    }
    yield { type: 'block-end', index: 0, block }
    yield { type: 'usage', usage: { inputTokens: 16, outputTokens: 4 } }
    yield { type: 'finish', reason: { kind: 'tool-calls' } }
  }
}

function attach(ctx, adapter) {
  ctx.on('subagent/start', (info) => {
    const t = adapter.task
    if (!t || info.parentSessionId !== t.id) return
    try {
      assert(t.worker && info.provider === 'spawn' && info.local)
      assert(!t.children.has(info.id) && !t.runs.has(info.runId))
      t.children.set(info.id, { runId: info.runId, ended: false })
      t.runs.add(info.runId)
    } catch (err) {
      t.problem = err
    }
  })
  ctx.on('subagent/end', (info) => {
    const t = adapter.task
    if (!t || info.parentSessionId !== t.id) return
    try {
      const child = t.children.get(info.id)
      assert(child && !child.ended && child.runId === info.runId)
      assert.equal(info.stopReason, 'completed')
      child.ended = true
    } catch (err) {
      t.problem ??= err
    }
  })
  ctx.tools.register(
    defineTool({
      name: toolName,
      description: 'Run two local fixture workers and wait for both.',
      parameters: {},
      output: {
        schema: { type: 'json' },
        render: () => [{ type: 'text', text: 'Two fixtures completed.' }],
      },
      async execute(_args, exec) {
        const t = adapter.task
        assert(t && exec.agent === t.agent && t.worker && t.requested && !t.used)
        t.used = true
        const start = async (index) => {
          const active = await ctx.subagents.startActivation({
            provider: 'spawn',
            parent: exec.agent,
            maxDepth: 1,
            delivery: 'caller',
            signal: exec.signal,
            label: 'fixture-' + index,
            agentOptions: selection(t.worker),
            prompt: [{ type: 'text', text: 'worker-input-' + index }],
          })
          const cancel = () => {
            void active.dispose().catch((err) => {
              t.problem ??= err
            })
          }
          exec.signal.addEventListener('abort', cancel, { once: true })
          try {
            exec.signal.throwIfAborted()
            const result = await active.result
            assert.equal(result.stopReason, 'completed')
            assert.equal(result.output[0].text, 'modelops-fixture-response')
          } finally {
            exec.signal.removeEventListener('abort', cancel)
            await active.dispose()
          }
        }
        const results = await Promise.allSettled([start(1), start(2)])
        const failed = results.find((x) => x.status === 'rejected')
        if (failed) {
          t.problem ??= failed.reason
          throw failed.reason
        }
        return { completed: 2 }
      },
    }),
  )
}

async function once(ctx, adapter, manifest, assignment, late = false) {
  const { root: parent, worker1: worker } = roles(assignment.arm)
  const id = 'session-' + randomUUID()
  const t = { parent, worker, id, late, children: new Map(), runs: new Set() }
  adapter.task = t
  const before = adapter.calls.length
  const handle = await ctx.agents.create({
    sessionId: id,
    meta: { cwd: process.cwd() },
    agentOptions: selection(parent),
    setup(scope) {
      installModelSelection(scope)
    },
  })
  const agent = (t.agent = handle.agent)
  let binding
  try {
    await agent.whenIdle()
    binding = ctx.modelOps.bindPlan(agent.session, {
      source: 'fixture',
      manifest,
      runId: assignment.runId,
    })
    agent.followup(
      createUserMessage({
        content: [{ type: 'text', text: 'private-input' }],
        source: { kind: 'user' },
      }),
    )
    await agent.whenIdle()
    if (late) {
      // Force a parent notification after the first turn, independent of scheduling.
      assert.equal(binding.snapshot().sessions[0].events.terminal, 'completed')
      const activation = await ctx.subagents.startActivation({
        provider: 'spawn',
        parent: agent,
        maxDepth: 1,
        delivery: 'parent',
        label: 'late-child',
        agentOptions: selection(worker),
        signal: AbortSignal.timeout(10000),
        prompt: [{ type: 'text', text: 'worker-input-late' }],
      })
      try {
        assert.equal((await activation.result).stopReason, 'completed')
      } finally {
        await activation.dispose()
      }
      await agent.whenIdle()
    }
    await ctx.sessions.flush(agent.session)
    if (t.problem) throw t.problem
    assert.equal(t.children.size, late ? 1 : worker ? 2 : 0)
    assert([...t.children.values()].every((x) => x.ended))
    const round = binding.snapshot()
    const checkedAt = Date.now()
    const rows = round.sessions.map((s) => s.events)
    const expected = late ? [id] : [id, ...t.children.keys()]
    const calls = adapter.calls.slice(before)
    assert.deepEqual(
      rows.map((r) => r.session),
      expected.map((s) => hash(s)),
    )
    const dispatch = expected.map((sessionId, i) => {
      const sent = calls.filter((c) => c.sessionId === sessionId)
      const h = t.children.get(sessionId)
      const row = rows[i]
      assert.equal(sent.length, worker && !i ? 2 : 1)
      assert.equal(row.attempts.length, sent.length)
      assert.deepEqual(row.gaps, late && !i ? ['MULTIPLE_TURNS'] : [])
      assert(sent.every((c, j) => sameRoute(c, row.attempts[j].route)))
      const { provider, model, reasoningEffort } = sent[0]
      // Independent adapter counters. The joining tool request uses fewer
      // tokens than a final answer. No worker requests a tool in this fixture.
      const usage = sumTokens(
        sent.map((_, j) =>
          worker && !i && !j && !late
            ? { inputTokens: 16, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 4 }
            : { inputTokens: 32, cacheReadTokens: 3, cacheWriteTokens: 0, outputTokens: 8 },
        ),
      )
      return {
        slot: i ? 'worker' + i : 'root',
        session: hash(sessionId),
        activationId: h ? hash(h.runId) : null,
        actual: {
          provider,
          model,
          reasoningEffort,
          backend: 'fixture-' + model,
          revision: 'r1',
          endpointSha256: hash('offline-' + model),
        },
        dispatches: sent.length,
        readOnly: i > 0,
        usage,
        paidUsd: null,
        subscriptionUnits: null,
      }
    })
    if (worker && !late)
      assert.deepEqual(sumTokens(rows.map((r) => r.usage)), {
        inputTokens: 112,
        cacheReadTokens: 9,
        cacheWriteTokens: 0,
        outputTokens: 28,
      })
    return { round, dispatch, checkedAt }
  } finally {
    binding?.release()
    await handle.dispose()
    adapter.task = null
  }
}

export function apply(ctx) {
  const exit = ctx.get('appExit')
  const adapter = new Adapter()
  ctx.llm.registerAdapter([provider], adapter)
  attach(ctx, adapter)
  async function run() {
    await ctx.get('loader')?.await()
    const design = planDesign('publishable', 1)
    design.dshVersion = process.env.DSH_TEST_VERSION
    for (const r of Object.values(design.routes)) r.provider = provider
    const c = design.cases[0]
    design.cases = [c]
    design.execution.followUpMs = 0
    const manifest = executionPlan(design)
    const plans = []
    const batches = []
    for (const a of [
      ...manifest.allocations,
      manifest.allocations.find((x) => x.arm === 'teamLight'),
    ]) {
      const late = plans.length === 4
      const { round, dispatch, checkedAt } = await once(ctx, adapter, manifest, a, late)
      const run = {
        version: 2,
        manifestId: manifest.manifestId,
        trials: [{ runId: a.runId, inputSha256: c.inputSha256, rounds: [round] }],
      }
      const proof = planProofTemplate(manifest, run)
      const { configurationSha256, splitSha256, verifierSha256 } = design.execution
      Object.assign(proof, {
        configurationSha256,
        splitSha256,
        verifierSha256,
        snapshot: design.snapshot,
      })
      Object.assign(proof.controls[0], selfCheck(c.task))
      const receipt = proof.trials[0]
      Object.assign(receipt, { interventions: 0, observedUntil: checkedAt })
      Object.assign(receipt.rounds[0], {
        sessions: dispatch,
        checked: true,
        checkedAt,
        outcome: 'pass',
        costComplete: true,
      })
      const batch = importExecutionBatch(manifest, run, proof)
      const [row] = batch.rows
      assert(
        !/session-|fixture-response|private-input|worker-input/.test(JSON.stringify([run, batch])),
      )
      if (late) {
        assert.equal(row.costUsd, null)
        assert(row.gaps.includes('MULTIPLE_TURNS') && row.gaps.includes('OUTSIDE_TURN'))
        assert(row.gaps.includes('SESSION_GAP') && row.gaps.includes('SESSION_COUNT'))
        plans.push({ arm: 'late', gaps: row.gaps })
      } else {
        assert.deepEqual(row.gaps, [])
        assert(row.costUsd > 0)
        plans.push({ arm: a.arm, sessions: row.sessions.length, calls: row.attempts })
        batches.push(batch)
      }
    }
    const result = analyzePlans(manifest, batches)
    assert.equal(result.audit.complete, 4)
    assert.equal(result.gate.verdict, 'insufficient')
    assert.equal(result.ci, null)
    assert.equal(result.activatable, false)
    writeFileSync(
      process.env.MODELOPS_ROLE_RECEIPT,
      JSON.stringify({
        plans,
        mockCalls: adapter.calls.length,
        complete: result.audit.complete,
        verdict: result.gate.verdict,
      }),
      { mode: 0o600, flag: 'wx' },
    )
  }
  void run().then(
    () => exit(0),
    (err) => {
      console.error(err)
      exit(1)
    },
  )
}
