import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  mkdtempSync,
  readFileSync,
  rmSync,
  readdirSync,
  statSync,
  writeFileSync,
  symlinkSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { spawnSync, execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { zstdCompressSync } from 'node:zlib'
import { root } from '../scripts/host-env.mjs'
import { fixture } from '../src/demo.mjs'
import { demo, generate, initialize, ingest, openPlan } from '../src/store.mjs'
import { json, readJson } from '../src/util.mjs'

const cli = join(root, 'src/cli.mjs')
function sandbox(t) {
  const temp = mkdtempSync(join(tmpdir(), 'dsh-modelops-tests-'))
  t.after(() => rmSync(temp, { recursive: true, force: true }))
  return temp
}
function call(cwd, ...args) {
  const out = spawnSync(process.execPath, [cli, ...args], { cwd, encoding: 'utf8' })
  assert.equal(out.status, 0, out.stderr)
  return JSON.parse(out.stdout)
}

test('plan, template, repeated CLI imports and report artifacts work in another cwd', async (t) => {
  const tmp = sandbox(t),
    dir = join(tmp, 'analysis')
  const { manifest, exports } = fixture('publishable', 6)
  writeFileSync(join(tmp, 'plan.json'), json(manifest.design))
  const plan = call(tmp, 'plan', 'plan.json', 'analysis')
  assert.equal(plan.allocated, 144)
  assert.equal(openPlan(dir).manifestId, manifest.manifestId)
  const files = []
  for (const [arm, { run, proof }] of Object.entries(exports)) {
    writeFileSync(join(tmp, arm + '.json'), json(run))
    writeFileSync(join(tmp, arm + '.checks'), json(proof))
    const args = [cli, 'import', 'analysis', arm, arm + '.json', '--proof', arm + '.checks']
    files.push(args, args)
  }
  const template = call(tmp, 'proof', 'analysis', 'light', 'light.json', 'template.json')
  assert.equal(readJson(template.template).trials[0].checked, null)
  const result = await Promise.all(
    files.map((args) => promisify(execFile)(process.execPath, args, { cwd: tmp })),
  )
  assert.equal(result.filter((x) => JSON.parse(x.stdout).duplicate).length, 2)
  const report = call(tmp, 'report', 'analysis')
  assert.equal(report.verdict, 'publishable')
  assert.equal(report.configurationChanged, false)
  const outputs = readdirSync(dirname(report.html)).sort()
  assert.deepEqual(outputs, [
    'findings.json',
    'policy.diff',
    'policy.json',
    'report.html',
    'report.json',
    'report.md',
  ])
  const page = readFileSync(report.html, 'utf8')
  assert(page.includes('模拟数据') && page.includes('按任务固定分流'))
  assert(!/<script|https?:\/\//i.test(page))
  assert(!page.includes('synthetic invoice case'))
  assert(readFileSync(join(dirname(report.html), 'report.md'), 'utf8').includes('离线选模回放'))
  assert.equal(call(tmp, 'report', 'analysis').json, report.json)
  const chunks = readdirSync(join(dir, 'ledger'))
  assert.equal(chunks.length, 2)
  assert.equal(statSync(join(dir, 'ledger', chunks[0])).mode & 0o077, 0)
  assert.equal(statSync(report.json).mode & 0o077, 0)
})
test('collection is append-only and accidental manifest/batch/report changes are detected', (t) => {
  const dir = join(sandbox(t), 'trial')
  const { manifest, exports } = fixture('retain', 6)
  initialize(dir, manifest.design)
  assert.throws(() => initialize(dir, { ...manifest.design, seed: 18 }), /another plan/)
  const x = exports.strong
  const receipt = ingest(dir, 'strong', x.run, x.proof)
  const { report, destination } = generate(dir)
  assert.equal(report.gate.verdict, 'insufficient')
  writeFileSync(join(destination, 'report.md'), 'local edits')
  assert.throws(() => generate(dir), /differs/)
  writeFileSync(join(dir, 'ledger', receipt.digest + '.json'), '{}')
  assert.throws(() => generate(dir), /digest/)
  const changed = readJson(join(dir, 'manifest.json'))
  changed.design.seed++
  writeFileSync(join(dir, 'manifest.json'), json(changed))
  assert.throws(() => openPlan(dir), /modified/)
})
test('diagnostic CLI rejects invalid input without echoing sensitive content or overwriting files', (t) => {
  const tmp = sandbox(t)
  const bad = join(tmp, 'bad.json')
  writeFileSync(bad, '{"secret":"must-never-be-echoed",')
  for (const args of [
    ['plan', bad, 'work'],
    ['profile', tmp],
    ['run', 'anything'],
    ['import'],
    ['trace', bad, 'x', 'r'],
  ]) {
    const res = spawnSync(process.execPath, [cli, ...args], { cwd: tmp, encoding: 'utf8' })
    assert.equal(res.status, 1)
    assert(!res.stderr.includes('must-never-be-echoed'))
  }
  assert.equal(readFileSync(bad, 'utf8'), '{"secret":"must-never-be-echoed",')
  symlinkSync(bad, join(tmp, 'link.json'))
  assert.throws(() => readJson(join(tmp, 'link.json')), /regular/)
})
test('explicit session paths support v4 JSONL and Zstandard without exporting conversation text', (t) => {
  const dir = sandbox(t)
  const log = [
    { type: 'session', version: 4, id: 'sensitive' },
    { type: 'turn/start', seq: 0, time: 10, data: { turn: 0 } },
    {
      type: 'request/header',
      seq: 1,
      time: 11,
      data: { header: { config: { model: 'm', provider: 'p' } } },
    },
    {
      type: 'assistant/message',
      seq: 2,
      time: 12,
      data: { usage: { inputTokens: 2, outputTokens: 1 }, message: 'private' },
    },
    { type: 'turn/end', seq: 3, time: 15, data: { reason: { kind: 'completed' } } },
  ]
    .map((v) => JSON.stringify(v))
    .join('\n')
  writeFileSync(join(dir, 'session.jsonl'), log)
  writeFileSync(join(dir, 'session.jsonl.zstd'), zstdCompressSync(log))
  const plain = call(dir, 'trace', 'session.jsonl', 'test', 'run')
  const compressed = call(dir, 'trace', 'session.jsonl.zstd', 'test', 'run')
  assert.deepEqual(plain, compressed)
  assert.equal(plain.attempts.length, 1)
  assert(!JSON.stringify(plain).match(/private|sensitive/))
})
test('demo replays identically; changed fixtures will not be overwritten', (t) => {
  const dir = join(sandbox(t), 'example')
  const first = demo(dir, 'insufficient')
  assert.equal(demo(dir, 'insufficient').destination, first.destination)
  writeFileSync(join(dir, 'fixtures', 'light.run.json'), '{}')
  assert.throws(() => demo(dir, 'insufficient'), /changed/)
})
