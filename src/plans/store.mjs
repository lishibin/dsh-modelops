import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { check, fingerprint, json, readJson, saveNew } from '../util.mjs'
import { appendBatch, assertDirectory, batches, saveManifest, writeReport } from '../store.mjs'
import { executionPlan, verifyExecutionPlan } from './design.mjs'
import { importExecutionBatch, reconcileExecution } from './evidence.mjs'
import { analyzePlans } from './analysis.mjs'
import { planFixture } from './demo.mjs'
import { planArtifacts } from './report.mjs'

export function openExecution(dir) {
  assertDirectory(dir)
  return verifyExecutionPlan(readJson(join(dir, 'manifest.json')))
}

export function initializeExecution(dir, design) {
  return saveManifest(dir, executionPlan(design), openExecution)
}

function summarizeImport(plan, inputs, preview = false) {
  const { rows, conflicts, quarantined } = reconcileExecution(plan, inputs)
  const gaps = new Map()
  for (const row of rows) for (const code of row.gaps) gaps.set(code, (gaps.get(code) ?? 0) + 1)
  const incomplete = rows.filter((r) => r.gaps.length).length
  return {
    conflicts,
    quarantined,
    missing: gaps.get('MISSING') ?? 0,
    incomplete,
    gaps: Object.fromEntries(gaps),
    complete: !quarantined && !incomplete,
    ...(preview
      ? {
          findings: rows
            .filter((r) => r.gaps.length && !r.gaps.includes('MISSING'))
            .map(({ caseId, trial, arm, gaps }) => ({ caseId, trial, arm, gaps })),
        }
      : {}),
  }
}

export function checkExecution(dir, run, proof) {
  const plan = openExecution(dir)
  const batch = importExecutionBatch(plan, run, proof)
  const inputs = batches(dir)
  const digest = fingerprint(batch)
  return {
    digest,
    duplicate: inputs.some((b) => fingerprint(b) === digest),
    written: false,
    checked: batch.rows.length,
    ...summarizeImport(plan, [...inputs, batch], true),
  }
}

export function ingestExecution(dir, run, proof) {
  const plan = openExecution(dir)
  const batch = importExecutionBatch(plan, run, proof)
  const saved = appendBatch(dir, batch)
  return { ...saved, imported: batch.rows.length, ...summarizeImport(plan, batches(dir)) }
}

export function generateExecution(dir) {
  const plan = openExecution(dir)
  const inputs = batches(dir)
  const report = analyzePlans(plan, inputs)
  return writeReport(dir, report, planArtifacts(report, reconcileExecution(plan, inputs).rows))
}

export function demoExecution(dir, scenario) {
  const { manifest, run, proof } = planFixture(scenario)
  initializeExecution(dir, manifest.design)
  for (const [name, value] of Object.entries({ design: manifest.design, run, proof })) {
    const path = join(dir, 'fixtures', name + '.json')
    if (!existsSync(path)) saveNew(path, json(value))
    else
      check(
        fingerprint(value) === fingerprint(readJson(path)),
        'Modified fixture file. Use a new directory.',
      )
  }
  ingestExecution(dir, run, proof)
  return generateExecution(dir)
}
