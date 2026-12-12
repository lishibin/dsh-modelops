import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { writeFileSync, appendFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
const host = createRequire(process.env.DSH_TEST_BIN)
const api = async (name) => import(pathToFileURL(host.resolve('@deepseek-ai/dsh-' + name)).href)
export const { LlmAdapter, createUserMessage } = await api('llm')
export const { installModelSelection } = await api('agent')
const { defineTool } = await api('tools')
export const provider = 'local-modelops-test'
export const selection = (model) => ({
  provider,
  model,
  reasoningEffort: model === 'light' ? 'low' : 'high',
})

// An in-process adapter, with a recording point after DSH has assembled the actual call.
export class Recorder extends LlmAdapter {
  calls = []
  onDispatch = () => {}
  async resolveModel(provider, model) {
    return {
      id: model,
      name: model,
      provider,
      reasoning: { efforts: ['low', 'high'].map((id) => ({ id, name: id })) },
    }
  }
  async *stream(options) {
    const { model, provider, reasoningEffort, sessionId, signal } = options
    this.calls.push({ sessionId, model, provider, reasoningEffort })
    if (process.env.MODELOPS_WIRE)
      appendFileSync(
        process.env.MODELOPS_WIRE,
        JSON.stringify({ sessionId, model, provider, reasoningEffort }) + '\n',
        { mode: 0o600 },
      )
    this.onDispatch(options)
    if (process.env.MODELOPS_TOOL && this.calls.length === 1) {
      const block = {
        type: 'tool-call',
        id: 'call_modelops',
        name: 'modelops_probe',
        arguments: '{}',
      }
      yield { type: 'block-start', index: 0, blockType: block.type }
      yield {
        type: 'tool-call-delta',
        index: 0,
        id: block.id,
        name: block.name,
        argumentsDelta: block.arguments,
      }
      yield { type: 'block-end', index: 0, block }
      yield { type: 'usage', usage: { inputTokens: 16, outputTokens: 4 } }
      yield { type: 'finish', reason: { kind: 'tool-calls' } }
      return
    }
    if (model === 'cancel') {
      if (!signal.aborted)
        await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }))
      signal.throwIfAborted()
    }
    let text = 'modelops-fixture-response'
    if (process.env.MODELOPS_FIXTURE_TASK) {
      // This test-only receipt is observed at dispatch, not reconstructed from a plan.
      writeFileSync(
        'actual.json',
        JSON.stringify({
          provider,
          model,
          reasoningEffort: reasoningEffort ?? null,
          backend: 'fixture-' + model,
          revision: 'r1',
        }),
        { flag: 'wx', mode: 0o600 },
      )
      text =
        model === 'light' && process.env.MODELOPS_FIXTURE_TASK === 'cross-file-refactor'
          ? 'negative'
          : 'solution'
    }
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text }
    yield { type: 'block-end', index: 0, block: { type: 'text', text } }
    yield {
      type: 'usage',
      usage: { inputTokens: 32, outputTokens: 8, cacheReadTokens: 3, reasoningTokens: 2 },
    }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}
export const name = 'modelops-test-provider'
export const inject = ['llm']
export function apply(ctx) {
  const recorder = new Recorder()
  ctx.llm.registerAdapter([provider], recorder)
  ctx.provide('modelOpsRecorder', recorder)
  if (process.env.MODELOPS_TOOL)
    ctx.get('tools').register(
      defineTool({
        name: 'modelops_probe',
        description: 'Record a local fixture effect.',
        parameters: {},
        output: {
          schema: { type: 'json' },
          render: () => [{ type: 'text', text: 'fixture-only tool response' }],
        },
        async execute() {
          appendFileSync(process.env.MODELOPS_TOOL, 'called\n', { mode: 0o600 })
          if (process.env.MODELOPS_STOP_TEST) {
            const { suspend } = await import('../src/control.mjs')
            suspend(process.env.MODELOPS_STOP_TEST)
          }
          return { ok: true }
        },
      }),
    )
  if (process.env.MODELOPS_WIRE)
    ctx.provide('modelOpsCatalog', {
      lookup(key, model) {
        if (key !== provider || !['light', 'strong'].includes(model)) return null
        return {
          provider,
          model,
          context: 8192,
          tools: ['read'],
          modalities: ['text'],
          efforts: ['high', 'low'],
          defaultEffort: null,
          backend: 'fixture-' + model,
          revision: 'r1',
          endpointSha256: createHash('sha256')
            .update('modelops-isolated-test-endpoint')
            .digest('hex'),
        }
      },
    })
}
