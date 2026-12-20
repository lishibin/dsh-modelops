// Loaded only for explicit commands in the dedicated modelops profile. Resolve
// peer APIs in the running launcher's module tree, never in the task directory.
import { createRequire } from 'node:module'
import { realpathSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { randomUUID } from 'node:crypto'
import { arms, DSH_VERSIONS } from './plan.mjs'
import { check, count, digest, hash, readJson } from './util.mjs'
import { routeOf, sameRoute, validName } from './events.mjs'

export function endpointHash(base) {
  const url = new URL(base)
  check(
    ['https:', 'http:'].includes(url.protocol) &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash,
    'Invalid endpoint',
  )
  return hash(url.href.replace(/\/+$/u, ''))
}

function localDeepSeek(ctx, route, api) {
  const entry = [...ctx.get('loader').entries()].find(
    (e) =>
      e.options.id === 'llm-deepseek' && e.options.name === '@deepseek-ai/dsh-llm-deepseek-api-key',
  )
  const config = entry?.fiber?.effectiveConfig
  if (!config) return null
  // Only non-secret provider configuration. No credentials, API calls or model
  // discovery during routing. The exact selected model must be in this catalog.
  const local = {}
  for (const k of ['baseURL', 'models', 'defaultContextWindow', 'thinking', 'reasoningEffort'])
    if (Object.hasOwn(config, k)) local[k] = config[k]
  const connection = api.protocol.resolveAdapterOptions(
    api.protocol.plainOptions(local),
    api.environment.launchEnvironmentOf(ctx),
  )
  const item = connection.models.find((m) => m.id === route.model)
  if (!item) return null
  const disabled = connection.defaults.thinking === 'disabled'
  return {
    provider: route.provider,
    model: item.id,
    context: item.contextWindow ?? connection.defaultContextWindow,
    modalities: item.inputModalities ?? ['text'],
    endpointSha256: endpointHash(connection.baseURL),
    efforts: disabled ? ['off'] : ['off', 'low', 'high', 'max'],
    defaultEffort: disabled ? 'off' : (connection.defaults.reasoningEffort ?? 'high'),
  }
}

function catalogOf(ctx, api, access) {
  const providers = new Set(
    ctx
      .get('llm')
      .listProviders()
      .map((p) => p.id),
  )
  const facts = {}
  for (const arm of arms) {
    const { provider, model } = access.routes[arm]
    if (!providers.has(provider)) continue
    try {
      const builtIn = provider === 'deepseek-official'
      const fact = builtIn
        ? localDeepSeek(ctx, { provider, model }, api)
        : ctx.get('modelOpsCatalog')?.lookup(provider, model)
      if (
        !fact ||
        fact.provider !== provider ||
        fact.model !== model ||
        !digest(fact.endpointSha256) ||
        !count(fact.context) ||
        !Array.isArray(fact.modalities) ||
        !fact.modalities.every(validName) ||
        !Array.isArray(fact.efforts) ||
        !fact.efforts.every(validName) ||
        !(fact.defaultEffort === null || fact.efforts.includes(fact.defaultEffort))
      )
        continue
      if (
        !builtIn &&
        (!validName(fact.backend) ||
          !validName(fact.revision) ||
          !Array.isArray(fact.tools) ||
          !fact.tools.every(validName))
      )
        continue
      const tools = access.routes[arm].tools.filter(
        (name) => (builtIn || fact.tools?.includes(name)) && ctx.get('tools')?.get(name) != null,
      )
      facts[arm] = {
        provider,
        model,
        context: fact.context,
        tools,
        modalities: [...fact.modalities],
        endpointSha256: fact.endpointSha256,
        efforts: [...fact.efforts],
        defaultEffort: fact.defaultEffort,
        ...(builtIn ? {} : { backend: fact.backend, revision: fact.revision }),
      }
    } catch {
      // One unverifiable route must not promote an arbitrary provider.
    }
  }
  return facts
}

function answerOf(session, first) {
  let answer = ''
  for (let i = first; i < session.seq; i++) {
    const event = session.eventAt(i)
    if (event?.type !== 'assistant/message') continue
    const text = event.data.message.content
      .filter((b) => b.type === 'text')
      .map((b) => b.text)
      .join('')
    if (text) answer = text
  }
  return answer
}

async function dispatch(ctx, api, { runId, selection, prompt, guard, signal, prices }) {
  const sessionId = 'session-' + randomUUID()
  const sessions = ctx.get('sessions')
  const { provider, model, reasoningEffort } = selection
  const handle = await ctx.get('agents').create({
    sessionId,
    meta: { cwd: process.cwd() },
    agentOptions: { provider, model, ...(reasoningEffort === null ? {} : { reasoningEffort }) },
    setup(scope) {
      api.agent.installModelSelection(scope)
    },
  })
  const { agent } = handle
  let binding,
    stopDispatch,
    failed = false,
    stopErrors
  const cancel = () => agent.cancel({ kind: 'user' })
  try {
    await agent.whenIdle()
    check(
      agent.session.id === sessionId && sameRoute(agent.model.current(), selection),
      'Unexpected initial session or route',
    )
    binding = ctx
      .get('modelOps')
      .bind(agent.session, { source: 'modelops-auto', runId, planned: selection })
    const firstSeq = agent.session.seq
    stopErrors = ctx.on('agent/error', ({ agent: subject }) => {
      if (subject === agent) failed = true
    })
    // The app owns this one-shot profile. Do not rewrite the prepared call,
    // forward unrelated sessions, or silently fall through to the default model.
    stopDispatch = ctx.on('llm/stream', (options, next) =>
      (async function* () {
        check(options.sessionId === sessionId, 'Unexpected model call')
        guard(routeOf(options))
        yield* next()
      })(),
    )
    signal?.addEventListener('abort', cancel, { once: true })
    guard(agent.model.current(), true)
    agent.followup(
      api.llm.createUserMessage({
        content: [{ type: 'text', text: prompt }],
        source: { kind: 'user' },
      }),
    )
    await agent.whenIdle()
    await sessions.flush(agent.session)
    const summary = binding.snapshot(prices)
    if (failed && !summary.terminal) summary.gaps.push('HOST_ERROR')
    return { summary, answer: answerOf(agent.session, firstSeq) }
  } finally {
    signal?.removeEventListener('abort', cancel)
    stopDispatch?.()
    stopErrors?.()
    binding?.release()
    await handle.dispose()
  }
}

export function launcherVersion(host = createRequire(realpathSync(process.argv[1]))) {
  const version = readJson(host.resolve('@deepseek-ai/dsh-agent/package.json')).version
  check(DSH_VERSIONS.includes(version), 'Unsupported DSH version')
  return version
}

export async function createHost(ctx) {
  check(ctx.get('profileContext')?.name === 'modelops', 'Use the isolated modelops profile')
  const loader = ctx.get('loader')
  const forbidden = [
    'headless-runner',
    'session-title-llm',
    'tool-subagent',
    'tool-subagent-fork',
    'tool-agent-team',
    'tool-workflow',
    'hmr',
  ]
  check(
    ![...loader.entries()].some(
      (e) => forbidden.includes(e.options.id) && e.fiber && !e.options.disabled,
    ),
    'Create a new isolated profile for Auto',
  )
  const host = createRequire(realpathSync(process.argv[1]))
  const version = launcherVersion(host)
  const load = async (name) => {
    const spec = '@deepseek-ai/dsh-' + name
    check(
      readJson(host.resolve(spec + '/package.json')).version === version,
      'Inconsistent DSH component versions',
    )
    return import(pathToFileURL(host.resolve(spec)).href)
  }
  const [llm, agent, environment, protocol] = await Promise.all(
    ['llm', 'agent', 'launch-environment', 'llm-deepseek'].map(load),
  )
  const api = { llm, agent, environment, protocol }
  return {
    catalog: (access, expected = version) => {
      check(version === expected, 'HOST_VERSION_MISMATCH')
      return catalogOf(ctx, api, access)
    },
    dispatch: (args) => dispatch(ctx, api, args),
  }
}
