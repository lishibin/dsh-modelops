import { arms, fields, priceTable } from './plan.mjs'
import { costUsd, tokens } from './usage.mjs'
import { sameRoute, routeOf } from './events.mjs'
import { check, count, digest, fingerprint, id, money, record } from './util.mjs'
import { decide } from './policy.mjs'
import { risk } from './statistics.mjs'

export const strategies = ['calibrated-pair', 'fixed-by-task', 'light', 'strong']
export const limit = 64 * 1024

function list(items, label) {
  check(
    Array.isArray(items) && items.length <= 128 && new Set(items).size === items.length,
    'Invalid ' + label,
  )
  for (const item of items) id(item, label)
}
function capabilities(value, zeroAllowed) {
  check(count(value.context) && (zeroAllowed || value.context > 0), 'Invalid context')
  list(value.tools, 'tools')
  list(value.modalities, 'modalities')
  check(value.modalities.includes('text'), 'Text input is required')
}

// Only a bounded, explicit feature vector enters the routing decision. Never merge
// user messages, tool output or a verifier's arbitrary fields into this object.
export function parseTask(task) {
  const keys = ['runId', 'task', 'files', 'lines', 'requirement', 'estimate']
  check(record(task) && Object.keys(task).every((k) => keys.includes(k)), 'Invalid task fields')
  id(task.runId, 'run ID')
  id(task.task, 'category')
  fields(task.requirement, 'context tools modalities', 'task requirements')
  capabilities(task.requirement, false)
  for (const [key, max] of [
    ['files', 100000],
    ['lines', 100000000],
  ]) {
    if (task[key] != null) check(count(task[key]) && task[key] <= max, 'Invalid ' + key)
  }
  if (task.estimate != null) {
    const usage = tokens(task.estimate)
    check(
      usage && Object.keys(task.estimate).every((k) => Object.hasOwn(usage, k)),
      'Expected estimated input, output and optional cache tokens',
    )
  }
  return structuredClone(task)
}

export function accessTemplate(design, workspace) {
  const { project, snapshot, featureVersion, verifierVersion, pricingVersion, expiresAt } = design
  const routes = {}
  for (const key of arms) {
    const r = design.routes[key]
    routes[key] = {
      ...routeOf(r),
      backend: r.backend,
      revision: r.revision,
      prices: r.prices,
      authorized: false,
      dataAllowed: false,
      endpointSha256: r.endpointSha256 ?? null,
      context: 0,
      tools: [],
      modalities: ['text'],
    }
  }
  return {
    schema: 1,
    workspace,
    project,
    snapshot,
    featureVersion,
    verifierVersion,
    pricingVersion,
    validUntil: expiresAt,
    allowedRoutes: [],
    warningUsd: null,
    routes,
  }
}

export function readAccess(value) {
  fields(
    value,
    'schema workspace project snapshot featureVersion verifierVersion pricingVersion validUntil allowedRoutes warningUsd routes',
    'access',
  )
  check(value.schema === 1 && digest(value.workspace), 'Invalid workspace binding')
  for (const k of ['project', 'snapshot', 'featureVersion', 'verifierVersion', 'pricingVersion'])
    id(value[k], k)
  check(
    typeof value.validUntil === 'string' &&
      Number.isFinite(Date.parse(value.validUntil)) &&
      new Date(value.validUntil).toISOString() === value.validUntil,
    'Invalid access expiration',
  )
  list(value.allowedRoutes, 'allowed routes')
  check(
    value.allowedRoutes.every((key) => arms.includes(key)),
    'Unknown route',
  )
  check(value.warningUsd === null || money(value.warningUsd), 'Invalid USD warning threshold')
  fields(value.routes, 'light strong', 'access routes')
  for (const key of arms) {
    const r = value.routes[key]
    fields(
      r,
      'provider model reasoningEffort backend revision prices authorized dataAllowed endpointSha256 context tools modalities',
      'route access',
    )
    check(
      routeOf(r) && (r.reasoningEffort === null || typeof r.reasoningEffort === 'string'),
      'Invalid selection',
    )
    id(r.backend, 'backend')
    id(r.revision, 'revision')
    if (r.prices !== null) priceTable(r.prices)
    check(
      typeof r.authorized === 'boolean' &&
        typeof r.dataAllowed === 'boolean' &&
        (r.endpointSha256 === null || digest(r.endpointSha256)),
      'Invalid route authorization',
    )
    capabilities(r, true)
  }
  return value
}

export function matchesDesign(access, design) {
  return (
    ['project', 'snapshot', 'featureVersion', 'verifierVersion', 'pricingVersion'].every(
      (key) => design[key] === access[key],
    ) &&
    arms.every((key) => {
      const a = access.routes[key],
        b = design.routes[key]
      return (
        sameRoute(a, b) &&
        a.backend === b.backend &&
        a.revision === b.revision &&
        a.endpointSha256 === b.endpointSha256 &&
        fingerprint(a.prices) === fingerprint(b.prices)
      )
    })
  )
}

export function selectArm(policy, request) {
  const { strategy, fixedByTask, threshold, fixedVerified } = policy
  check(strategies.includes(strategy), 'Invalid strategy')
  const baseline = { requested: 'strong', score: null }
  if (!Object.hasOwn(fixedByTask, request.task)) return { ...baseline, source: 'UNKNOWN_TASK' }
  if (arms.includes(strategy)) return { requested: strategy, score: null, source: 'SINGLE_MODEL' }
  const fixed = { requested: fixedByTask[request.task], score: null }
  if (strategy === 'fixed-by-task') return { ...fixed, source: 'FIXED_BY_TASK' }
  if (request.files == null || request.lines == null || threshold === null)
    return fixedVerified
      ? { ...fixed, source: 'FIXED_FALLBACK' }
      : { ...baseline, source: 'BASELINE_ONLY' }
  const score = risk(request)
  return { requested: score <= threshold ? 'light' : 'strong', score, source: 'FILES_LINES_V1' }
}

export function estimateBudget(task, prices, warningUsd) {
  const estimatedUsd = costUsd(task.estimate, prices)
  const warning =
    estimatedUsd === null
      ? 'UNKNOWN_ESTIMATE'
      : warningUsd !== null && estimatedUsd >= warningUsd
        ? 'BUDGET_WARNING'
        : null
  return { estimatedUsd, warningUsd, warning, hardLimit: false }
}

const intersection = (a, b) => a.filter((item) => b.includes(item))
const permitted = (access, key) =>
  access.allowedRoutes.includes(key) &&
  access.routes[key].authorized === true &&
  access.routes[key].dataAllowed === true

// A live grant can narrow a confirmed grant immediately. It cannot add a new
// endpoint, context capacity, modality or tool to an already approved version.
export function routeTask(policy, task, live, catalog) {
  const choice = selectArm(policy, task)
  const approved = policy.access
  const allowed = [],
    registered = {},
    problems = {}
  for (const key of arms) {
    const a = approved.routes[key],
      b = live.routes[key],
      fact = catalog?.[key]
    if (!permitted(approved, key) || !permitted(live, key)) continue
    allowed.push(key)
    if (
      !fact ||
      !sameRoute(a, b) ||
      !digest(a.endpointSha256) ||
      b.endpointSha256 !== a.endpointSha256 ||
      fact.endpointSha256 !== a.endpointSha256 ||
      fact.provider !== a.provider ||
      fact.model !== a.model ||
      (fact.backend != null && fact.backend !== a.backend) ||
      (fact.revision != null && fact.revision !== a.revision)
    ) {
      problems[key] = !fact ? 'UNREGISTERED' : 'ENDPOINT_MISMATCH'
      continue
    }
    const effortOk =
      a.reasoningEffort === null
        ? fact.defaultEffort === null
        : Array.isArray(fact.efforts) && fact.efforts.includes(a.reasoningEffort)
    if (!effortOk || !count(fact.context) || !Array.isArray(fact.modalities)) {
      problems[key] = 'UNSUPPORTED'
      continue
    }
    registered[key] = {
      ...b,
      context: Math.min(a.context, b.context, fact.context),
      modalities: intersection(intersection(a.modalities, b.modalities), fact.modalities),
      tools: intersection(intersection(a.tools, b.tools), fact.tools ?? []),
    }
  }
  const decision = decide({
    requested: choice.requested,
    baseline: 'strong',
    allowed,
    registered,
    routes: approved.routes,
    requirement: task.requirement,
  })
  for (const rejection of decision.rejects)
    rejection.reason = problems[rejection.route] ?? rejection.reason
  const target = approved.routes[decision.route]
  return {
    ...choice,
    ...decision,
    reason:
      decision.reason ?? (decision.action === 'fallback' ? 'BASELINE_FALLBACK' : choice.source),
    selection: routeOf(target),
    capabilityVersion: fingerprint(catalog),
    budget: target ? estimateBudget(task, target.prices, live.warningUsd) : null,
  }
}
