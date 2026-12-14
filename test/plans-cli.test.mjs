import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readdirSync, statSync, writeFileSync, existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { root } from '../scripts/host-env.mjs'
import { main } from '../src/commands.mjs'
import { json, readJson } from '../src/util.mjs'
import { fixtureForDesign, planDesign } from '../src/plans/demo.mjs'
import {
  openExecution,
  initializeExecution,
  generateExecution,
  importExecutionBatch,
} from '../src/index.mjs'

function temp(t) {
  const home = mkdtempSync(join(tmpdir(), 'modelops-execution-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  return home
}
test('installed-style CLI round trip from a different directory is idempotent across simultaneous imports', async (t) => {
  const home = temp(t)
  const cli = async (...args) => {
    const { stdout } = await promisify(execFile)(
      process.execPath,
      [join(root, 'src/cli.mjs'), 'plans', ...args],
      { cwd: home },
    )
    return JSON.parse(stdout)
  }
  const d = planDesign('publishable', 2)
  d.gates.minGroups = 2
  d.gates.resamples = 800
  const { manifest, run, proof } = fixtureForDesign(d)
  for (const [k, v] of Object.entries({ design: d, run, proof }))
    writeFileSync(join(home, k + '.json'), json(v))
  const init = await cli('init', 'design.json', 'study')
  assert.equal(init.manifestId, manifest.manifestId)
  const dir = join(home, 'study')
  assert.deepEqual(openExecution(dir), manifest)
  const template = readJson((await cli('template', 'study', 'raw.json')).path)
  assert.equal(template.trials.length, 80)
  assert.equal(template.trials[0].rounds[0].sessions[0].events, null)
  const chunk = await cli('template', 'study', 'chunk.json', '--offset', '72', '--limit', '20')
  assert.equal(chunk.trials, 8)
  assert.deepEqual(readJson(chunk.path).trials, template.trials.slice(72))
  await assert.rejects(cli('template', 'study', 'invalid.json', '--offset', '80'), /offset/)
  await assert.rejects(cli('template', 'study', 'invalid.json', '--limit', '0'), /limit/)
  const blank = readJson((await cli('proof', 'study', 'run.json', 'blank.json')).path)
  assert.equal(blank.trials[0].observedUntil, null)
  const incomplete = await cli('check', 'study', 'run.json', '--proof', 'blank.json')
  assert.equal(incomplete.complete, false)
  assert.equal(incomplete.written, false)
  assert.equal(incomplete.findings.length, 80)
  assert(incomplete.gaps.CONTROL_FAILURE > 0)
  const ready = await cli('check', 'study', 'run.json', '--proof', 'proof.json')
  assert.equal(ready.complete, true)
  assert.equal(existsSync(join(dir, 'ledger')), false)
  await assert.rejects(cli('template', 'study', 'raw.json'), /EEXIST/)
  await assert.rejects(cli('import', 'study', 'run.json'), /--proof/)
  const imports = await Promise.all(
    [1, 2].map(() => cli('import', 'study', 'run.json', '--proof', 'proof.json')),
  )
  assert.equal(imports.filter((x) => x.duplicate).length, 1)
  assert.equal(ready.digest, imports[0].digest)
  proof.trials[0].interventions++
  writeFileSync(join(home, 'other.json'), json(proof))
  const conflict = await cli('check', 'study', 'run.json', '--proof', 'other.json')
  assert.equal(conflict.complete, false)
  assert.equal(conflict.conflicts, 1)
  assert.deepEqual(conflict.findings[0].gaps, ['CONFLICT'])
  const ledger = join(dir, 'ledger')
  assert.equal(readdirSync(ledger).length, 1)
  const file = join(ledger, readdirSync(ledger)[0])
  assert.equal(statSync(file).mode & 0o077, 0)
  const output = await cli('report', 'study')
  assert.equal(output.activatable, false)
  assert.equal(output.configurationChanged, false)
  assert.equal(output.verdict, 'review')
  assert.equal(readJson(output.json).audit.complete, 80)
  assert.equal((await cli('report', 'study')).json, output.json)
  assert.equal(existsSync(join(dirname(output.json), 'policy.json')), false)
  writeFileSync(output.html, 'modified by owner')
  assert.throws(() => generateExecution(dir), /Existing report differs/)
  writeFileSync(file, '{}')
  assert.throws(() => generateExecution(dir), /digest mismatch/)
})

test('no execution-plan study is readable through v1 activation commands or vice versa', (t) => {
  const home = temp(t),
    dir = join(home, 'v2')
  const d = planDesign('publishable', 1)
  initializeExecution(dir, d)
  const control = join(home, 'control')
  for (const argv of [
    ['report', dir],
    ['simulate', dir, join(root, 'examples/task.json')],
    ['access', dir, control],
    ['review', dir, control],
  ])
    assert.throws(() => main(argv))
  assert.equal(existsSync(control), false)
  assert.throws(() => main(['plans', 'activate', dir]), /Unknown/)
  assert.throws(() => main(['plans', 'report', dir, '--confirm', 'yes']), /Unknown/)
  assert.throws(() => initializeExecution(dir, { ...d, seed: 10 }), /another plan/)
  const old = join(home, 'v1')
  main(['plan', join(root, 'examples/design.json'), old])
  assert.throws(() => openExecution(old), /v2/)
  assert.match(main(['plans', '--help']), /plans import/)
})

test('preregistered repository schedules reject pre-registration runs and expired designs', (t) => {
  const home = temp(t)
  const d = planDesign('publishable', 1)
  d.kind = 'repository'
  const manifest = initializeExecution(home, d)
  assert(manifest.registeredAt > 0)
  assert.deepEqual(initializeExecution(home, d), manifest)
  const { manifest: m, run, proof } = fixtureForDesign(d)
  const batch = importExecutionBatch(m, run, proof)
  assert(batch.rows.every((r) => r.costUsd === null && r.gaps.includes('INVALID_TIME')))
  assert.throws(
    () =>
      initializeExecution(join(home, 'expired'), { ...d, expiresAt: '2020-01-01T00:00:00.000Z' }),
    /expired/,
  )
})
