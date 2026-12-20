import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { check, digest, fingerprint, hash, id, readJson } from './util.mjs'
import { assertDirectory } from './store.mjs'
import {
  appendOnce,
  checkCurrent,
  controlRoot,
  loadAccess,
  loadVersion,
  pointer,
} from './control.mjs'
import { parseTask, routeTask } from './routing.mjs'
import { sameRoute } from './events.mjs'
import { DSH_VERSION } from './plan.mjs'

function files(dir, runId) {
  const root = join(controlRoot(dir), 'runs')
  assertDirectory(root)
  const key = hash(id(runId, 'run ID'))
  return { claim: join(root, key + '.claim.json'), result: join(root, key + '.receipt.json') }
}

export function receipt(dir, runId) {
  const paths = files(dir, runId)
  const claim = readJson(paths.claim)
  check(claim.runId === runId, 'Claim does not match task')
  if (!existsSync(paths.result)) return { ...claim, state: 'PENDING_RECONCILIATION' }
  const result = readJson(paths.result)
  check(result.claimId === fingerprint(claim), 'Receipt does not match claim')
  return { ...claim, ...result }
}

const refuse = (reason, runId) => ({ action: 'abstain', reason, runId, confirm: null })
function eligibility(policy, access, task, catalog) {
  checkCurrent(policy, access)
  return routeTask(policy, task, access, catalog(access, policy.dshVersion ?? DSH_VERSION))
}

export function preview(dir, raw, catalog, shadowVersion) {
  const task = parseTask(raw)
  const active = pointer(dir)
  if (active.state !== 'ACTIVE') return refuse(active.state, task.runId)
  const version = shadowVersion ?? active.version
  const policy = loadVersion(dir, version)
  const access = loadAccess(dir)
  let decision
  try {
    decision = eligibility(policy, access, task, catalog)
  } catch (error) {
    const reason = ['EXPIRED', 'STALE_EVIDENCE', 'HOST_VERSION_MISMATCH'].includes(error.message)
      ? error.message
      : 'REVIEW_REQUIRED'
    return refuse(reason, task.runId)
  }
  const summary = {
    runId: task.runId,
    task: task.task,
    taskHash: fingerprint(task),
    strategy: policy.strategy,
    version,
    sequence: active.sequence,
    authority: fingerprint(access),
    ...decision,
  }
  if (decision.action === 'abstain' || shadowVersion) return { ...summary, confirm: null }
  if (existsSync(files(dir, task.runId).claim)) return refuse('RUN_ALREADY_CLAIMED', task.runId)
  return { ...summary, confirm: fingerprint(summary) }
}

export function shadow(dir, task, catalog, version) {
  const active = preview(dir, task, catalog)
  const proposed = preview(dir, task, catalog, version)
  return {
    mode: 'shadow',
    calls: 0,
    runId: task.runId,
    active: { ...active, confirm: null },
    proposed,
    disagreement: (active.route ?? null) !== (proposed.route ?? null),
  }
}

// A single explicit invocation may enqueue once. A fresh run ID represents an
// independent task. Lost acknowledgements never trigger an automatic retry.
export async function runTask(dir, raw, confirm, prompt, host, signal) {
  const task = parseTask(raw)
  const plan = preview(dir, task, host.catalog)
  if (plan.action === 'abstain') return { ok: false, decision: plan }
  check(digest(confirm) && confirm === plan.confirm, 'Preview changed. Confirm a fresh preview.')
  check(
    typeof prompt === 'string' && prompt.trim() && Buffer.byteLength(prompt) <= 1024 * 1024,
    'Supply a nonempty task on stdin, up to 1 MiB',
  )
  signal?.throwIfAborted()
  const active = pointer(dir)
  check(active.sequence === plan.sequence && active.version === plan.version, 'Policy changed')
  const policy = loadVersion(dir, plan.version)
  const paths = files(dir, task.runId)
  const claim = {
    schema: 1,
    runId: task.runId,
    startedAt: new Date().toISOString(),
    decision: plan,
    project: policy.access.project,
    pricingVersion: policy.access.pricingVersion,
    verifierVersion: policy.access.verifierVersion,
  }
  try {
    appendOnce(paths.claim, claim)
  } catch (error) {
    if (error.code === 'EEXIST')
      return { ok: false, decision: refuse('RUN_ALREADY_CLAIMED', task.runId) }
    throw error
  }
  let enqueued = false,
    blocked = false
  function guard(selection, enqueue = false) {
    try {
      check(!blocked, 'Previous dispatch was stopped')
      signal?.throwIfAborted()
      const state = pointer(dir)
      check(state.state === 'ACTIVE' && state.stop === active.stop, 'SUSPENDED')
      check(
        enqueue ? !enqueued && state.sequence === plan.sequence : enqueued,
        'Unexpected dispatch',
      )
      const access = loadAccess(dir)
      const next = eligibility(policy, access, task, host.catalog)
      check(
        next.route === plan.route &&
          sameRoute(selection, plan.selection) &&
          next.capabilityVersion === plan.capabilityVersion,
        'Route no longer eligible',
      )
      if (enqueue) {
        check(fingerprint(access) === plan.authority, 'Authorization changed')
        enqueued = true
      }
    } catch {
      blocked = true
      throw new Error('ModelOps stopped dispatch')
    }
  }
  const prices = policy.access.routes[plan.route].prices
  let summary = null,
    state = 'RECONCILE',
    answer = ''
  try {
    const result = await host.dispatch({
      runId: task.runId,
      selection: structuredClone(plan.selection),
      prompt,
      guard,
      signal,
      prices,
    })
    summary = result.summary
    check(
      enqueued && summary?.runId === task.runId && sameRoute(summary.planned, plan.selection),
      'Mismatched session',
    )
    if (blocked) state = 'STOPPED'
    else if (signal?.aborted || summary.terminal === 'aborted') state = 'CANCELLED'
    else if (
      summary.terminal === 'completed' &&
      summary.attempts.length &&
      summary.attempts.every((a) => sameRoute(a.route, plan.selection))
    ) {
      state = 'COMPLETED'
      answer = result.answer
    } else if (['error', 'blocked', 'max-tokens'].includes(summary.terminal)) state = 'FAILED'
  } catch {
    // Do not persist provider errors. They can contain prompts, URLs or other secrets.
    if (signal?.aborted) state = 'CANCELLED'
    else if (blocked) state = 'STOPPED'
  }
  const cost = summary?.observedCostUsd ?? null
  const warningUsd = plan.budget.warningUsd
  const result = {
    claimId: fingerprint(claim),
    finishedAt: new Date().toISOString(),
    state,
    enqueued,
    summary,
    outcome: 'UNVERIFIED',
    observedWarning:
      cost === null
        ? 'COST_UNKNOWN'
        : warningUsd !== null && cost >= warningUsd
          ? 'BUDGET_WARNING'
          : null,
  }
  appendOnce(paths.result, result)
  return { ok: state === 'COMPLETED', answer, receipt: { ...claim, ...result } }
}

export async function readPrompt(stream) {
  check(!stream.isTTY, 'Pipe a prompt on stdin. Use preview before run.')
  const chunks = []
  let size = 0
  for await (const chunk of stream) {
    size += Buffer.byteLength(chunk)
    check(size <= 1024 * 1024, 'Task exceeds 1 MiB')
    chunks.push(Buffer.from(chunk))
  }
  return Buffer.concat(chunks).toString('utf8')
}
