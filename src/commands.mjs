import { resolve } from 'node:path'
import { zstdDecompressSync } from 'node:zlib'
import { readFileSync, lstatSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { inspectLog } from './events.mjs'
import { check, json, readJson, readText, saveNew } from './util.mjs'
import { generate, initialize, ingest, openPlan, proofTemplate, demo } from './store.mjs'
import { verdicts } from './report.mjs'
import { DSH_VERSION, EVAL_VERSION } from './plan.mjs'
import { createProfile } from './profile.mjs'

const help = `DSH ModelOps 0.1.0 · local, read-only evaluation
  dsh-modelops demo DIR [--scenario publishable|retain|insufficient|borderline]
  dsh-modelops profile NEW_DSH_HOME
  dsh-modelops plan DESIGN.json DIR
  dsh-modelops proof DIR light|strong RUN.json OUTPUT.json
  dsh-modelops import DIR light|strong RUN.json [--proof CHECKS.json]
  dsh-modelops report DIR [--current CURRENT_DESIGN.json]
  dsh-modelops trace SESSION.jsonl[.zstd] SOURCE RUN_ID [--prices PRICES.json] [--out SUMMARY.json]

Results are local. Only profile creates a new isolated DSH profile. No existing profile is modified.
Use dsh-eval ${EVAL_VERSION} exports and DSH ${DSH_VERSION} logical v4 logs.
A zero exit code means the command succeeded. Inspect gate.verdict in report.json.`

const spec = {
  demo: [1, 'scenario'],
  profile: [1],
  plan: [2],
  proof: [4],
  import: [3, 'proof'],
  report: [1, 'current'],
  trace: [3, 'prices', 'out'],
}
function traceText(file) {
  if (!file.endsWith('.zstd')) return readText(file)
  const st = lstatSync(file)
  check(st.isFile() && st.size <= 64 * 1024 * 1024, 'Invalid compressed log')
  return zstdDecompressSync(readFileSync(file), { maxOutputLength: 64 * 1024 * 1024 }).toString('utf8')
}
function result({ report: r, destination }) {
  return {
    verdict: r.gate.verdict,
    label: verdicts[r.gate.verdict],
    reason: r.gate.reason,
    preview: r.preview,
    kind: r.kind,
    state: r.package.state,
    configurationChanged: false,
    html: resolve(destination, 'report.html'),
    json: resolve(destination, 'report.json'),
  }
}
export function main(argv) {
  const [command, ...args] = argv
  if (command === '--version') return '0.1.0'
  if (!command || ['--help', '-h', 'help'].includes(command)) return help
  check(Object.hasOwn(spec, command), 'Unknown command. Use --help.')
  const [n, ...options] = spec[command]
  const { values: v, positionals: p } = parseArgs({
    args,
    allowPositionals: true,
    strict: true,
    options: Object.fromEntries(options.map((o) => [o, { type: 'string' }])),
  })
  check(
    p.length === n && p.every(Boolean) && Object.values(v).every(Boolean),
    'Wrong arguments. Use --help.',
  )
  const [dir, arm, input, out] = p
  switch (command) {
    case 'profile':
      return createProfile(dir)
    case 'demo':
      return result(demo(dir, v.scenario))
    case 'plan': {
      const m = initialize(arm, readJson(dir))
      return {
        manifestId: m.manifestId,
        allocated: m.allocations.length,
        path: resolve(arm, 'manifest.json'),
      }
    }
    case 'import':
      return ingest(dir, arm, readJson(input), v.proof ? readJson(v.proof) : undefined)
    case 'proof': {
      const template = proofTemplate(openPlan(dir), arm, readJson(input))
      saveNew(out, json(template))
      return {
        template: resolve(out),
        message: 'Empty template. Independent checks are still required.',
      }
    }
    case 'trace': {
      const data = inspectLog(traceText(dir), {
        source: arm,
        runId: input,
        prices: v.prices ? readJson(v.prices) : undefined,
      })
      if (!v.out) return data
      saveNew(v.out, json(data))
      return { path: resolve(v.out), gaps: data.gaps, attempts: data.attempts.length }
    }
    case 'report':
      return result(generate(dir, { current: v.current ? readJson(v.current) : undefined }))
  }
}
export function execute(args) {
  try {
    const value = main(args)
    process.stdout.write(typeof value === 'string' ? value + '\n' : json(value))
    return 0
  } catch (error) {
    const message =
      error instanceof TypeError && !error.code ? 'Invalid structured input' : error.message
    process.stderr.write(
      'dsh-modelops: ' + message.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').slice(0, 320) + '\n',
    )
    return 1
  }
}
