import { arms, fields, validateDesign } from '../plan.mjs'
import { strategies } from '../routing.mjs'
import { check, count, digest, fingerprint, record } from '../util.mjs'

export const planArms = ['strong', 'light', 'teamStrong', 'teamLight']
export function roles(arm) {
  check(planArms.includes(arm), 'Unknown execution arm')
  if (arms.includes(arm)) return { root: arm }
  const worker = arm === 'teamLight' ? 'light' : 'strong'
  return { root: 'strong', worker1: worker, worker2: worker }
}

export function exclusion(c) {
  if (c.split === 'unknown') return 'UNKNOWN_CATEGORY'
  if (c.delegationAllowed === false) return 'NOT_AUTHORIZED'
  if (c.readOnlyWorkers === false) return 'WRITABLE_WORKERS'
  if (c.coupled === true) return 'COUPLED'
  if (c.independentChecks === false) return 'SHARED_CHECK'
  if (count(c.parts) && c.parts < 2) return 'SINGLE_PART'
  if (
    c.delegationAllowed !== true ||
    c.readOnlyWorkers !== true ||
    c.coupled !== false ||
    c.independentChecks !== true ||
    !count(c.parts)
  )
    return 'UNKNOWN_BOUNDARY'
  return null
}
export const eligible = (c) => exclusion(c) === null
export const roundId = (runId, index) =>
  index === 0 ? runId : fingerprint([runId, 'rework', index])
export const slotId = (round, slot) => (slot === 'root' ? round : fingerprint([round, slot]))

export function validatePlanDesign(d) {
  check(
    d?.version === 2 && d.featureVersion === 'execution-v1' && Array.isArray(d.cases),
    'Expected execution design v2',
  )
  const { execution, incumbent, ...base } = d
  const inputs = new Map()
  const cases = d.cases.map((c) => {
    fields(
      c,
      'id task group split files lines inputSha256 parts coupled independentChecks readOnlyWorkers delegationAllowed',
      'execution case',
    )
    const {
      inputSha256,
      parts,
      coupled,
      independentChecks,
      readOnlyWorkers,
      delegationAllowed,
      ...simple
    } = c
    check(
      digest(inputSha256) && (!inputs.has(inputSha256) || inputs.get(inputSha256) === c.group),
      'Invalid input fingerprint or cross-group input leakage',
    )
    inputs.set(inputSha256, c.group)
    check(parts === null || (count(parts) && parts <= 100000), 'Invalid part count')
    check(
      [coupled, independentChecks, readOnlyWorkers, delegationAllowed].every(
        (v) => v === null || typeof v === 'boolean',
      ),
      'Invalid delegation features',
    )
    return simple
  })
  validateDesign({ ...base, version: 1, featureVersion: 'files-lines-v1', cases })
  fields(
    execution,
    'configurationSha256 splitSha256 verifierSha256 followUpMs',
    'execution protocol',
  )
  check(
    [
      execution.configurationSha256,
      execution.splitSha256,
      execution.verifierSha256,
      ...arms.map((a) => d.routes[a].endpointSha256),
    ].every(digest),
    'Missing host, split, verifier or endpoint fingerprint',
  )
  check(
    count(execution.followUpMs) && execution.followUpMs <= 31536000000,
    'Invalid follow-up duration',
  )
  // A supplied incumbent has already been chosen outside this experiment.
  // Otherwise re-fit the v0.2 rule on calibration only.
  if (incumbent !== null) {
    fields(
      incumbent,
      'reportVersion strategy fixedByTask fixedVerified threshold',
      'incumbent policy',
    )
    check(
      digest(incumbent.reportVersion) &&
        strategies.includes(incumbent.strategy) &&
        typeof incumbent.fixedVerified === 'boolean' &&
        record(incumbent.fixedByTask) &&
        Object.keys(incumbent.fixedByTask).length === Object.keys(d.tasks).length &&
        Object.keys(d.tasks).every((task) => arms.includes(incumbent.fixedByTask[task])) &&
        (incumbent.threshold === null ||
          (Number.isSafeInteger(incumbent.threshold) && incumbent.threshold >= -1)),
      'Invalid frozen v0.2 policy',
    )
  }
  return d
}

export function executionPlan(design, registeredAt) {
  const d = validatePlanDesign(structuredClone(design))
  registeredAt ??= d.kind === 'fixture' ? 0 : Date.now()
  check(
    count(registeredAt) &&
      (d.kind === 'fixture'
        ? registeredAt === 0
        : registeredAt > 0 && registeredAt < Date.parse(d.expiresAt)),
    'Invalid registration or expired design',
  )
  const manifestId = fingerprint({ design: d, registeredAt })
  const allocations = []
  for (const c of d.cases) {
    for (let trial = 1; trial <= d.repeats; trial++) {
      // The fingerprint includes the preregistered seed. Sort within each
      // matched block so exporting a plan twice never re-randomizes it.
      const block = (eligible(c) ? planArms : planArms.slice(0, 2)).map((arm) => ({
        caseId: c.id,
        trial,
        arm,
        runId: fingerprint([manifestId, c.id, trial, arm]),
      }))
      block.sort((a, b) => (a.runId < b.runId ? -1 : 1))
      allocations.push(...block)
    }
  }
  return { manifestId, registeredAt, design: d, allocations }
}

export function verifyExecutionPlan(value) {
  const expected = executionPlan(value?.design, value?.registeredAt)
  check(
    fingerprint(expected) === fingerprint(value),
    'Execution plan or allocation list was modified',
  )
  return expected
}
