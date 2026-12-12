import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { spawnSync } from 'node:child_process'
import { root } from '../scripts/host-env.mjs'
import { editAccess, studyAt } from '../scripts/runtime-data.mjs'
import { build, refresh, report } from '../scripts/testdata.mjs'
import { hash, json } from '../src/util.mjs'

test('shell workflow, private control root, workspace checks, rollback and emergency exit', (t) => {
  const home = mkdtempSync(join(tmpdir(), 'modelops-cli-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const work = join(home, 'project'),
    study = join(home, 'study'),
    dir = join(home, 'settings')
  mkdirSync(work)
  studyAt(study, 'publishable')
  const cli = join(root, 'src/cli.mjs')
  function invoke(cwd, expected, ...args) {
    const result = spawnSync(process.execPath, [cli, ...args], { cwd, encoding: 'utf8' })
    assert.equal(result.status, expected, result.stderr)
    return expected === 0 ? JSON.parse(result.stdout) : result.stderr
  }
  const call = (...args) => invoke(work, 0, ...args)
  const error = (...args) => invoke(work, 1, ...args)
  assert.match(error('access', study, join(work, 'control')), /outside/)
  assert.deepEqual(call('access', study, dir).allowedRoutes, [])
  assert.match(error('review', study, dir), /authorized/)
  assert.match(error('access', study, dir), /new or empty/)
  editAccess(dir, (a) => {
    a.allowedRoutes = ['light', 'strong']
    for (const r of Object.values(a.routes))
      Object.assign(r, { context: 8192, authorized: true, dataAllowed: true })
  })
  const { version } = call('review', study, dir)
  assert.equal(call('activate', dir, '--confirm', version).version, version)
  assert.equal(call('status', dir).state, 'ACTIVE')
  assert.equal(call('status', dir).sequence, call('activate', dir, '--confirm', version).sequence)
  const next = call('review', study, dir, '--strategy', 'fixed-by-task')
  assert.deepEqual(call('compare', dir, version, next.version).changed.strategy, [
    'calibrated-pair',
    'fixed-by-task',
  ])
  assert.equal(call('activate', dir, '--confirm', next.version).previous, version)
  assert.equal(call('activate', dir, '--confirm', version).previous, next.version)
  assert.match(
    error('run', dir, join(root, 'examples/task.json'), '--confirm', version),
    /dedicated/,
  )
  assert.match(invoke(home, 1, 'review', study, dir), /outside|Workspace/)
  assert.equal(invoke(home, 0, 'suspend', dir).state, 'SUSPENDED')
  assert.equal(call('status', dir).state, 'SUSPENDED')
  assert.deepEqual(call('ledger', dir).groups, [])
  assert.equal(
    call('endpoint', 'https://EXAMPLE.INVALID:443/anthropic/').endpointSha256,
    hash('https://example.invalid/anthropic'),
  )
  for (const endpoint of [
    'file:///invalid',
    'https://example.invalid/?s=foo',
    'https://a:b@example.invalid/',
  ])
    assert.match(error('endpoint', endpoint), /Invalid endpoint/)
  const existing = JSON.parse(readFileSync(join(dir, 'access.json'), 'utf8'))
  writeFileSync(join(dir, 'access.json'), json({ ...existing, unknown: true }))
  assert.match(error('activate', dir, '--confirm', version), /fields/)
})
test('registered endpoints are enforced in every receipt, including both arms', () => {
  const data = build()
  const endpoint = hash('https://example.invalid')
  for (const arm of ['light', 'strong']) {
    data.m.design.routes[arm].endpointSha256 = endpoint
    for (const trial of data[arm].proof.trials) trial.actual.endpointSha256 = endpoint
  }
  assert.equal(report(refresh(data)).gate.verdict, 'publishable')
  delete data.light.proof.trials[0].actual.endpointSha256
  data.strong.proof.trials[0].actual.endpointSha256 = hash('other')
  const r = report(data)
  assert.equal(r.audit.gaps.BACKEND_UNVERIFIED, 2)
  assert.equal(r.gate.verdict, 'insufficient')
})
test('published version, package manifest, lock and CLI agree', () => {
  const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  const lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8'))
  const cli = spawnSync(process.execPath, [join(root, 'src/cli.mjs'), '--version'], {
    encoding: 'utf8',
  })
  assert.equal(manifest.version, lock.version)
  assert.equal(manifest.version, lock.packages[''].version)
  assert.equal(cli.stdout.trim(), manifest.version)
})
