import {
  existsSync,
  lstatSync,
  readdirSync,
  linkSync,
  unlinkSync,
  mkdtempSync,
  renameSync,
  rmSync,
} from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { check, ensureDir, fingerprint, json, readJson, saveNew, readText } from './util.mjs'
import { arms, plan, verifyPlan, KEY } from './plan.mjs'
import { importRun, reconcile } from './importer.mjs'
import { analyze } from './analyze.mjs'
import { artifacts } from './report.mjs'
import { fixture } from './demo.mjs'

export function assertDirectory(path) {
  check(lstatSync(path).isDirectory(), 'Expected an ordinary directory')
}
export function initialize(dir, design) {
  return saveManifest(dir, plan(design), openPlan)
}
export function saveManifest(dir, manifest, open) {
  ensureDir(dir)
  assertDirectory(dir)
  if (existsSync(join(dir, 'manifest.json'))) {
    const current = open(dir)
    check(
      fingerprint(current.design) === fingerprint(manifest.design),
      'Directory already belongs to another plan',
    )
    return current
  }
  check(!readdirSync(dir).length, 'Use a new or empty experiment directory')
  const body = json(manifest)
  check(Buffer.byteLength(body) <= 64 * 1024 * 1024, 'Manifest exceeds the 64 MiB file limit')
  saveNew(join(dir, 'manifest.json'), body)
  return manifest
}
export function openPlan(dir) {
  assertDirectory(dir)
  return verifyPlan(readJson(join(dir, 'manifest.json')))
}
export function batches(dir) {
  const root = join(dir, 'ledger')
  if (!existsSync(root)) return []
  assertDirectory(root)
  return readdirSync(root)
    .sort()
    .filter((name) => !name.endsWith('.tmp'))
    .map((file) => {
      check(/^[a-f0-9]{64}\.json$/.test(file), 'Unexpected file in ledger')
      const batch = readJson(join(root, file))
      check(fingerprint(batch) + '.json' === file, 'Ledger digest mismatch')
      return batch
    })
}

// A complete immutable content-addressed batch is linked in once. Readers see
// either the previous set of batches or a whole new batch, never a partial row.
export function ingest(dir, arm, run, proof) {
  const manifest = openPlan(dir)
  const batch = importRun(manifest, arm, run, proof)
  const { digest, duplicate } = appendBatch(dir, batch)
  const snapshot = reconcile(manifest, batches(dir))
  return {
    arm,
    digest,
    duplicate,
    imported: batch.rows.length,
    conflicts: snapshot.conflicts,
    quarantined: snapshot.quarantined,
    missing: snapshot.rows.filter((r) => r.gaps.includes('MISSING')).length,
  }
}
export function appendBatch(dir, batch) {
  const root = join(dir, 'ledger')
  ensureDir(root)
  assertDirectory(root)
  const digest = fingerprint(batch),
    path = join(root, digest + '.json')
  const temp = join(root, '.' + randomUUID() + '.tmp')
  const body = json(batch)
  check(
    Buffer.byteLength(body) <= 64 * 1024 * 1024,
    'Ledger exceeds 64 MiB. Split the input into smaller batches.',
  )
  saveNew(temp, body)
  let duplicate = false
  try {
    linkSync(temp, path)
  } catch (error) {
    if (error.code !== 'EEXIST') throw error
    check(fingerprint(readJson(path)) === digest, 'Ledger digest mismatch')
    duplicate = true
  } finally {
    unlinkSync(temp)
  }
  return { digest, duplicate }
}

export function proofTemplate(manifest, arm, run) {
  check(arms.includes(arm), 'Invalid route')
  importRun(manifest, arm, run)
  const map = new Map(manifest.allocations.map((a) => [KEY(a.caseId, a.trial, a.arm), a]))
  return {
    version: 1,
    manifestId: manifest.manifestId,
    arm,
    runDigest: fingerprint(run),
    verifierVersion: manifest.design.verifierVersion,
    controls: manifest.design.cases.map((c) => ({
      caseId: c.id,
      positive: null,
      negative: null,
      noop: null,
    })),
    trials: run.cases.map((t) => {
      const allocation = map.get(KEY(t.caseId, t.trial, arm))
      check(allocation, 'Trial not in manifest')
      return {
        caseId: allocation.caseId,
        trial: allocation.trial,
        runId: allocation.runId,
        traceSha256:
          typeof t.traceSha256 === 'string' && /^[a-f0-9]{64}$/.test(t.traceSha256)
            ? t.traceSha256
            : null,
        actual: null,
        checked: null,
        passed: null,
        wallMs: null,
        costComplete: null,
      }
    }),
  }
}
export function generate(dir, options) {
  const manifest = openPlan(dir),
    inputs = batches(dir)
  const report = analyze(manifest, inputs, options)
  const files = artifacts(report, reconcile(manifest, inputs).rows)
  return writeReport(dir, report, files)
}
export function writeReport(dir, report, files) {
  const root = join(dir, 'reports')
  ensureDir(root)
  assertDirectory(root)
  // The analysis version stays stable across presentation-only revisions.
  const destination = join(
    root,
    report.version.slice(0, 16) + '-' + fingerprint(files).slice(0, 12),
  )
  if (existsSync(destination)) {
    assertDirectory(destination)
    for (const [name, body] of Object.entries(files)) {
      check(
        readText(join(destination, name)) === body,
        'Existing report differs from expected contents',
      )
    }
  } else {
    const staging = mkdtempSync(join(root, '.render-'))
    try {
      for (const [name, body] of Object.entries(files)) saveNew(join(staging, name), body)
      renameSync(staging, destination)
    } finally {
      rmSync(staging, { recursive: true, force: true })
    }
  }
  return { report, destination }
}
export function demo(dir, scenario) {
  const { manifest, exports } = fixture(scenario)
  initialize(dir, manifest.design)
  const path = join(dir, 'fixtures', 'design.json')
  if (!existsSync(path)) saveNew(path, json(manifest.design))
  else
    check(
      fingerprint(readJson(path)) === fingerprint(manifest.design),
      'Demo files changed. Use a new directory.',
    )
  for (const [arm, { run, proof }] of Object.entries(exports)) {
    for (const [type, value] of Object.entries({ run, proof })) {
      const path = join(dir, 'fixtures', arm + '.' + type + '.json')
      if (!existsSync(path)) saveNew(path, json(value))
      else
        check(
          fingerprint(readJson(path)) === fingerprint(value),
          'Demo files changed. Use a new directory.',
        )
    }
    ingest(dir, arm, run, proof)
  }
  return generate(dir)
}
