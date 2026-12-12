// Test-only network boundary for one isolated DSH child. No outgoing fetch.
import { appendFileSync } from 'node:fs'
import { strict as assert } from 'node:assert'
assert(process.env.MODELOPS_LOCAL_MESSAGES)
globalThis.fetch = async (url, request) => {
  assert.equal(String(url), 'https://messages.modelops.invalid/anthropic/v1/messages')
  assert.equal(request.method, 'POST')
  const body = JSON.parse(request.body)
  const event = { model: body.model, effort: body.output_config?.effort, stream: body.stream }
  appendFileSync(process.env.MODELOPS_LOCAL_MESSAGES, JSON.stringify(event) + '\n', { mode: 0o600 })
  const events = [
    {
      type: 'message_start',
      message: {
        usage: { input_tokens: 100, cache_read_input_tokens: 4, cache_creation_input_tokens: 6 },
      },
    },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'test-response' } },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 20 } },
    { type: 'message_stop' },
  ]
  return new Response(
    events.map((e) => 'event: ' + e.type + '\ndata: ' + JSON.stringify(e) + '\n\n').join(''),
    { status: 200, headers: { 'content-type': 'text/event-stream' } },
  )
}
