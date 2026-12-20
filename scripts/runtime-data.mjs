// Test-only simulated repository evidence and stand-in endpoint. Never ship this
// module, its authorizations or any generated 'repository' records in the package.
import { join } from 'node:path'
import { writeFileSync } from 'node:fs'
import { strict as assert } from 'node:assert'
import { initialize, ingest } from '../src/store.mjs'
import { KEY, arms } from '../src/plan.mjs'
import { hash, fingerprint, json, readJson } from '../src/util.mjs'
import { initializeAccess, review, activate } from '../src/control.mjs'
import { build } from './testdata.mjs'
import { requiredHost } from './host-env.mjs'

export const endpoint = hash('modelops-isolated-test-endpoint')
export const example = (runId = 'r-001') => ({
  runId,
  task: 'local-fix',
  files: 1,
  lines: 12,
  requirement: { context: 4096, tools: ['read'], modalities: ['text'] },
  estimate: { inputTokens: 8000, outputTokens: 1000 },
})
export const catalog = () =>
  Object.fromEntries(
    arms.map((key) => [
      key,
      {
        provider: 'local-modelops-test',
        model: key,
        backend: 'fixture-' + key,
        revision: 'r1',
        endpointSha256: endpoint,
        context: 8192,
        tools: ['read'],
        modalities: ['text'],
        efforts: ['high', 'low'],
        defaultEffort: null,
      },
    ]),
  )
export function editAccess(dir, update) {
  const path = join(dir, 'access.json')
  const a = readJson(path)
  update(a)
  writeFileSync(path, json(a), { mode: 0o600 })
  return a
}
export function studyAt(study, scenario, connection) {
  const data = build(scenario)
  const d = data.m.design
  d.dshVersion = connection?.dshVersion ?? requiredHost
  d.kind = 'repository'
  d.experimentId = 'isolated-test-' + scenario
  for (const arm of arms) {
    d.routes[arm].provider = connection?.provider ?? 'local-modelops-test'
    d.routes[arm].model = connection?.models?.[arm] ?? arm
    d.routes[arm].endpointSha256 = connection?.endpointSha256 ?? endpoint
  }
  const manifest = initialize(study, d)
  const index = new Map(manifest.allocations.map((a) => [KEY(a.caseId, a.trial, a.arm), a.runId]))
  for (const arm of arms) {
    const { run, proof } = data[arm]
    proof.manifestId = manifest.manifestId
    run.model = d.routes[arm].model
    run.createdAt = Date.now()
    proof.runDigest = fingerprint(run)
    for (const t of proof.trials) {
      t.actual.provider = d.routes[arm].provider
      t.actual.model = d.routes[arm].model
      t.actual.endpointSha256 = d.routes[arm].endpointSha256
      t.runId = index.get(KEY(t.caseId, t.trial, arm))
    }
    ingest(study, arm, run, proof)
  }
  return d
}

export function setup(home, { scenario = 'publishable', active = true, connection } = {}) {
  const study = join(home, 'study'),
    dir = join(home, 'control')
  const design = studyAt(study, scenario, connection)
  initializeAccess(study, dir)
  editAccess(dir, (a) => {
    a.allowedRoutes = [...arms]
    a.warningUsd = 0.001
    for (const r of Object.values(a.routes))
      Object.assign(r, { authorized: true, dataAllowed: true, context: 8192, tools: ['read'] })
  })
  const result = { study, dir, design }
  if (!active) return result
  const { version } = review(study, dir)
  assert.equal(activate(dir, version).state, 'ACTIVE')
  return { ...result, version }
}
