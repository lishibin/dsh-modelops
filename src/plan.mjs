import { check, count, digest, fingerprint, id, record } from './util.mjs'
import { validName } from './events.mjs'
import { priceFields, validPrices } from './usage.mjs'

export const arms = ['light', 'strong']
export const EVAL_VERSION = '0.5.40'
export const DSH_VERSION = '0.2.2-rc.5'
// Installation uses engines.dsh. A study and an Auto policy require an
// exact runtime whose session and usage records have been tested.
export const DSH_VERSIONS = Object.freeze([DSH_VERSION, '0.3.0-rc.2', '0.3.0-rc.3', '0.3.0-rc.4'])
export const KEY = (caseId, trial, arm) => [caseId, trial, arm].join(':')
export const isFraction = (n) => Number.isFinite(n) && n >= 0 && n <= 1

export function fields(o, names, scope) {
  check(record(o), 'Expected object: ' + scope)
  const expected = names.split(' ')
  check(
    Object.keys(o).length === expected.length && expected.every((k) => Object.hasOwn(o, k)),
    'Wrong fields for ' + scope + '. Expected ' + names,
  )
}
function range(value, lo, hi, name) {
  check(count(value) && value >= lo && value <= hi, 'Invalid ' + name)
}
export function priceTable(p) {
  fields(p, priceFields.join(' '), 'USD per million tokens')
  check(validPrices(p), 'Invalid price')
  return p
}

export function validateDesign(d) {
  fields(
    d,
    'version experimentId project snapshot verifierVersion pricingVersion featureVersion dshVersion evalVersion kind benchmark seed repeats expiresAt routes tasks cases gates',
    'design',
  )
  check(d.version === 1 && d.featureVersion === 'files-lines-v1', 'Unsupported design or features')
  check(
    DSH_VERSIONS.includes(d.dshVersion) && d.evalVersion === EVAL_VERSION,
    'Unsupported host or eval version',
  )
  check(['repository', 'fixture'].includes(d.kind), 'Invalid evidence kind')
  for (const k of ['experimentId', 'project', 'verifierVersion', 'pricingVersion', 'benchmark'])
    id(d[k], k)
  check(
    typeof d.snapshot === 'string' && /^[0-9a-f]{7,64}$/.test(d.snapshot),
    'Expected a repository commit',
  )
  check(
    typeof d.expiresAt === 'string' &&
      Number.isFinite(Date.parse(d.expiresAt)) &&
      new Date(d.expiresAt).toISOString() === d.expiresAt,
    'Expected expiresAt in UTC ISO format',
  )
  range(d.repeats, 1, 100, 'repeats')
  range(d.seed, 0, 0x7fffffff, 'seed')
  fields(d.routes, 'light strong', 'routes')
  for (const arm of arms) {
    const r = d.routes[arm]
    const target = r?.endpointSha256 === undefined ? '' : ' endpointSha256'
    fields(
      r,
      'provider model reasoningEffort backend revision benchmarkSha256 prices' + target,
      arm,
    )
    if (target) check(digest(r.endpointSha256), 'Invalid endpoint fingerprint')
    check(
      validName(r.provider) &&
        validName(r.model) &&
        (r.reasoningEffort === null || validName(r.reasoningEffort)),
      'Invalid route',
    )
    id(r.backend, 'backend alias')
    id(r.revision, 'model revision')
    check(digest(r.benchmarkSha256), 'Expected SHA-256 per benchmark')
    if (r.prices !== null) priceTable(r.prices)
  }
  const identity = (r) => [r.provider, r.model, r.reasoningEffort, r.backend, r.revision].join(' ')
  check(identity(d.routes.light) !== identity(d.routes.strong), 'Duplicate route')
  check(
    record(d.tasks) && Object.keys(d.tasks).length > 0 && Object.keys(d.tasks).length <= 32,
    'Invalid tasks',
  )
  for (const [task, cfg] of Object.entries(d.tasks)) {
    id(task, 'task')
    fields(cfg, 'weight critical', 'task')
    check(
      Number.isFinite(cfg.weight) &&
        cfg.weight > 0 &&
        cfg.weight <= 1e6 &&
        typeof cfg.critical === 'boolean',
      'Invalid task constraints',
    )
  }
  const g = d.gates
  fields(
    g,
    'minPass nonInferiority criticalDrop minSavings maxP95Ms minGroups confidence resamples',
    'gates',
  )
  check(
    [g.minPass, g.nonInferiority, g.criticalDrop, g.minSavings].every(isFraction) &&
      g.minPass > 0 &&
      g.minSavings > 0,
    'Invalid gate proportions',
  )
  check(
    isFraction(g.confidence) && g.confidence >= 0.8 && g.confidence <= 0.99,
    'Invalid confidence',
  )
  range(g.maxP95Ms, 1, 86_400_000, 'maxP95Ms')
  range(g.minGroups, 2, 10000, 'minGroups')
  range(g.resamples, 200, 20000, 'resamples')
  check(
    Array.isArray(d.cases) && d.cases.length && d.cases.length * d.repeats <= 50000,
    'Invalid sample count',
  )
  const ids = new Set(),
    groups = new Map()
  for (const c of d.cases) {
    fields(c, 'id task group split files lines', 'case')
    id(c.id, 'case ID')
    id(c.group, 'group')
    id(c.task, 'case task')
    check(!ids.has(c.id), 'Duplicate case')
    ids.add(c.id)
    check(['calibration', 'holdout', 'unknown'].includes(c.split), 'Invalid split')
    check(
      Object.hasOwn(d.tasks, c.task) === (c.split !== 'unknown'),
      'Invalid known/unknown category',
    )
    const stratum = c.task + '/' + c.split
    check(!groups.has(c.group) || groups.get(c.group) === stratum, 'Group leakage or mixed strata')
    groups.set(c.group, stratum)
    range(c.files, 0, 100000, 'file count')
    range(c.lines, 0, 100000000, 'line count')
  }
  return d
}
export function plan(design, registeredAt) {
  const d = validateDesign(structuredClone(design))
  // Fixture identities stay reproducible. Repository assignments bind a local
  // registration timestamp, so older batches can be reviewed but not promoted.
  registeredAt ??= d.kind === 'fixture' ? 0 : Date.now()
  check(
    count(registeredAt) && (d.kind === 'fixture' || registeredAt > 0),
    'Invalid registration timestamp',
  )
  const manifestId = fingerprint({ design: d, registeredAt })
  const allocations = []
  for (const c of d.cases)
    for (let trial = 1; trial <= d.repeats; trial++)
      for (const arm of arms) {
        allocations.push({
          caseId: c.id,
          trial,
          arm,
          runId: fingerprint([manifestId, c.id, trial, arm]),
        })
      }
  return { manifestId, registeredAt, design: d, allocations }
}
export function verifyPlan(value) {
  const expected = plan(value?.design, value?.registeredAt)
  check(fingerprint(expected) === fingerprint(value), 'Manifest or allocation list was modified')
  return expected
}
