import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  linkSync,
  unlinkSync,
  openSync,
  closeSync,
  fsyncSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join, resolve, sep } from 'node:path'
import { randomUUID } from 'node:crypto'
import { openPlan, batches, assertDirectory } from './store.mjs'
import { arms, DSH_VERSION, validateDesign } from './plan.mjs'
import { analyze } from './analyze.mjs'
import { check, digest, fingerprint, hash, json, readJson, saveNew } from './util.mjs'
import {
  accessTemplate,
  readAccess,
  matchesDesign,
  limit,
  strategies,
  estimateBudget,
  selectArm,
  parseTask,
} from './routing.mjs'

const cwd = () => realpathSync(process.cwd())
const workspace = () => hash(cwd())
const same = (a, b) => fingerprint(a) === fingerprint(b)

export function controlRoot(dir) {
  const resolved = realpathSync(dir)
  assertDirectory(dir)
  const stat = lstatSync(resolved)
  check(
    (stat.mode & 0o077) === 0 && (!process.getuid || stat.uid === process.getuid()),
    'Control directory must be private and owned by the current user',
  )
  return resolved
}

function taskRoot(dir) {
  const root = controlRoot(dir)
  check(
    root !== cwd() && !root.startsWith(cwd() + sep),
    'Use a private control directory outside the task workspace',
  )
  return root
}

export function initializeAccess(study, dir, current) {
  const plan = openPlan(study)
  const design = current ? validateDesign(readJson(current)) : plan.design
  check(design.project === plan.design.project, 'Project mismatch')
  const template = accessTemplate(design, workspace())
  mkdirSync(resolve(dir), { recursive: true, mode: 0o700 })
  const root = taskRoot(dir)
  check(!readdirSync(root).length, 'Use a new or empty control directory')
  for (const sub of ['versions', 'state', 'runs']) mkdirSync(join(root, sub), { mode: 0o700 })
  const path = join(root, 'access.json')
  saveNew(path, json(template))
  return { path, project: design.project, allowedRoutes: [], state: 'INACTIVE' }
}

export function loadAccess(dir) {
  const access = readAccess(readJson(join(taskRoot(dir), 'access.json'), limit))
  check(access.workspace === workspace(), 'Workspace mismatch')
  return access
}

// Publish a fully written record without replacing another process's record.
// A crash can leave a staging file. It cannot expose a partial claim or receipt.
export function appendOnce(path, value) {
  const parent = dirname(path)
  assertDirectory(parent)
  const temp = join(parent, '.' + randomUUID() + '.tmp')
  const fd = openSync(temp, 'wx', 0o600)
  try {
    try {
      writeFileSync(fd, json(value))
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
    linkSync(temp, path)
    const directory = openSync(parent, 'r')
    try {
      fsyncSync(directory)
    } finally {
      closeSync(directory)
    }
  } finally {
    unlinkSync(temp)
  }
}

function evidence(source) {
  const plan = openPlan(source.study)
  const inputs = batches(source.study)
  const current = source.current ? validateDesign(readJson(source.current)) : null
  const design = current ?? plan.design
  const evidenceId = fingerprint({
    manifest: plan.manifestId,
    current,
    batches: inputs.map((b) => fingerprint(b)).sort(),
  })
  return { plan, inputs, current, design, evidenceId }
}

export function proposal(report, strategy = 'calibrated-pair') {
  check(strategies.includes(strategy), 'Unknown strategy')
  return {
    strategy,
    threshold: report.policy.threshold,
    fixedByTask: report.policy.byTask,
    fixedVerified: report.gate.quality.fixed === 'pass',
    reportVersion: report.version,
  }
}

export function simulate(study, raw, strategy) {
  const task = parseTask(raw)
  const report = analyze(openPlan(study), batches(study))
  const policy = proposal(report, strategy)
  const plan = selectArm(policy, task)
  return {
    preview: true,
    executable: false,
    kind: report.kind,
    verdict: report.gate.verdict,
    strategy: policy.strategy,
    ...plan,
    budget: estimateBudget(task, report.package.routes[plan.requested].prices, null),
  }
}

function derive(source, access, strategy) {
  const { plan, inputs, current, design, evidenceId } = evidence(source)
  check(
    plan.design.kind === 'repository' && design.kind === 'repository',
    'Fixture data is preview-only. Use simulate.',
  )
  check(
    arms.every((key) => digest(plan.design.routes[key].endpointSha256)),
    'Auto requires pre-registered endpoint fingerprints and matching adapter evidence',
  )
  check(
    matchesDesign(access, design),
    'Access and design differ. Review routes, scope and pricing.',
  )
  const report = analyze(plan, inputs, { current })
  const policy = proposal(report, strategy)
  check(
    !report.reasons.length &&
      !report.expired &&
      report.change !== 'retest' &&
      report.ci &&
      report.policy.ready &&
      report.gate.bestStatic,
    'Incomplete, stale or unverified evidence',
  )
  const qualityKey = strategy === 'fixed-by-task' ? 'fixed' : strategy
  if (strategy === 'calibrated-pair') {
    check(report.gate.verdict === 'publishable', 'Dynamic routing did not pass every holdout gate')
  } else {
    check(
      report.gate.quality[qualityKey] === 'pass' &&
        report.stats[qualityKey].costPerSuccess !== null,
      'Static strategy failed holdout quality, latency or cost checks',
    )
  }
  check(Date.parse(access.validUntil) > Date.now(), 'Access expired')
  check(
    access.allowedRoutes.some((key) => {
      const r = access.routes[key]
      return r.authorized && r.dataAllowed && digest(r.endpointSha256) && r.context > 0
    }),
    'No endpoint has been authorized',
  )
  return {
    schema: 1,
    source,
    evidenceId,
    // Existing v0.2 / v0.3 policies implicitly pin the original host.
    ...(design.dshVersion === DSH_VERSION ? {} : { dshVersion: design.dshVersion }),
    ...policy,
    access,
    expiresAt: design.expiresAt,
    manifestId: plan.manifestId,
    review: report.change,
    verdict: report.gate.verdict,
    bestStatic: report.gate.bestStatic,
    quality: report.gate.quality,
    savings: report.savings,
  }
}

function versionPath(root, version) {
  check(digest(version), 'Expected a full reviewed SHA-256 version')
  assertDirectory(join(root, 'versions'))
  return join(root, 'versions', version + '.json')
}

export function loadVersion(dir, version) {
  const value = readJson(versionPath(controlRoot(dir), version), limit * 2)
  check(fingerprint(value) === version && value.schema === 1, 'Policy digest mismatch')
  return value
}

export function review(study, dir, strategy = 'calibrated-pair', current) {
  const source = { study: realpathSync(study), current: current ? realpathSync(current) : null }
  const access = loadAccess(dir)
  const candidate = derive(source, access, strategy)
  const version = fingerprint(candidate)
  const file = versionPath(controlRoot(dir), version)
  if (!existsSync(file)) {
    try {
      appendOnce(file, candidate)
    } catch (error) {
      if (error.code !== 'EEXIST') throw error
    }
  }
  loadVersion(dir, version)
  const { source: _local, ...details } = candidate
  return { version, state: 'VALIDATED', ...details }
}

export function pointer(dir) {
  const state = join(controlRoot(dir), 'state')
  assertDirectory(state)
  const files = readdirSync(state)
    .filter((f) => !f.endsWith('.tmp'))
    .sort()
  if (!files.length) return { sequence: 0, stop: 0, state: 'INACTIVE', version: null }
  const name = files.at(-1)
  check(name === String(files.length).padStart(12, '0') + '.json', 'Control history gap')
  const last = readJson(join(state, name), limit)
  check(
    last.sequence === files.length &&
      digest(last.version) &&
      ['ACTIVE', 'SUSPENDED'].includes(last.state) &&
      Number.isSafeInteger(last.stop),
    'Invalid control state',
  )
  return last
}

function transition(dir, prior, next) {
  const sequence = prior.sequence + 1
  const item = { sequence, previous: prior.version, at: new Date().toISOString(), ...next }
  const path = join(controlRoot(dir), 'state', String(sequence).padStart(12, '0') + '.json')
  try {
    appendOnce(path, item)
  } catch (e) {
    if (e.code === 'EEXIST') throw new Error('Concurrent policy change. Inspect status and retry.')
    throw e
  }
  return item
}

// Recompute from the actual ledger, never from editable report.json/policy.json.
// Activating a prior version is a rollback with the very same validation.
export function activate(dir, version) {
  const prior = pointer(dir)
  const policy = loadVersion(dir, version)
  const current = derive(policy.source, loadAccess(dir), policy.strategy)
  check(fingerprint(current) === version, 'Evidence or authorization changed. Review again.')
  if (prior.version === version && prior.state === 'ACTIVE') return prior
  return transition(dir, prior, { state: 'ACTIVE', version, stop: prior.stop })
}

export function suspend(dir) {
  const prior = pointer(dir)
  if (prior.state !== 'ACTIVE') return prior
  return transition(dir, prior, {
    state: 'SUSPENDED',
    version: prior.version,
    stop: prior.stop + 1,
  })
}

export function checkCurrent(policy, access, now = Date.now()) {
  check(
    Date.parse(policy.expiresAt) > now &&
      Date.parse(access.validUntil) > now &&
      Date.parse(policy.access.validUntil) > now,
    'EXPIRED',
  )
  const { design, evidenceId } = evidence(policy.source)
  check(
    evidenceId === policy.evidenceId &&
      (policy.dshVersion ?? DSH_VERSION) === design.dshVersion &&
      matchesDesign(access, design) &&
      access.workspace === policy.access.workspace,
    'STALE_EVIDENCE',
  )
}

export function status(dir) {
  const active = pointer(dir)
  if (active.state !== 'ACTIVE') return active
  const policy = loadVersion(dir, active.version)
  let reason,
    grants = []
  try {
    const access = loadAccess(dir)
    checkCurrent(policy, access)
    grants = arms.filter((key) =>
      [policy.access, access].every(
        (a) =>
          a.allowedRoutes.includes(key) && a.routes[key].authorized && a.routes[key].dataAllowed,
      ),
    )
  } catch (error) {
    reason = ['EXPIRED', 'STALE_EVIDENCE'].includes(error.message)
      ? error.message
      : 'REVIEW_REQUIRED'
  }
  return {
    ...active,
    ...(reason ? { state: 'STALE', reason } : {}),
    grants,
    strategy: policy.strategy,
    project: policy.access.project,
    expiresAt: policy.expiresAt,
  }
}

export function compareVersions(dir, left, right) {
  const a = loadVersion(dir, left),
    b = loadVersion(dir, right)
  const changed = {}
  for (const k of [
    'strategy',
    'threshold',
    'fixedByTask',
    'expiresAt',
    'quality',
    'savings',
    'evidenceId',
  ]) {
    if (!same(a[k], b[k])) changed[k] = [a[k], b[k]]
  }
  for (const k of Object.keys(a.access)) {
    if (k !== 'routes' && !same(a.access[k], b.access[k]))
      changed['access.' + k] = [a.access[k], b.access[k]]
  }
  for (const k of arms) {
    if (!same(a.access.routes[k], b.access.routes[k]))
      changed['routes.' + k] = [a.access.routes[k], b.access.routes[k]]
  }
  return { left, right, changed }
}
