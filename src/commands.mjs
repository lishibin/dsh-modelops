import { resolve } from 'node:path'
import { zstdDecompressSync } from 'node:zlib'
import { readFileSync, lstatSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { inspectLog } from './events.mjs'
import { check, json, readJson, readText, saveNew } from './util.mjs'
import { generate, initialize, ingest, openPlan, proofTemplate, demo } from './store.mjs'
import { verdicts } from './report.mjs'
import { DSH_VERSIONS, EVAL_VERSION } from './plan.mjs'
import { createProfile } from './profile.mjs'
import {
  initializeAccess,
  loadAccess,
  activate,
  review,
  suspend,
  status,
  simulate,
  compareVersions,
} from './control.mjs'
import { readPrompt, runTask, preview, shadow } from './dispatch.mjs'
import { acceptanceTemplate, importAcceptance, inspectReceipt, ledger } from './ledger.mjs'
import { limit } from './routing.mjs'
import { endpointHash } from './host.mjs'
import { planProofTemplate, runTemplate } from './plans/templates.mjs'
import {
  checkExecution,
  demoExecution,
  generateExecution,
  ingestExecution,
  initializeExecution,
  openExecution,
} from './plans/store.mjs'
import manifest from '../package.json' with { type: 'json' }

const help = `DSH ModelOps ${manifest.version} · local evaluation and opt-in Auto
  dsh-modelops demo DIR [--scenario publishable|retain|insufficient|borderline]
  dsh-modelops profile NEW_DSH_HOME
  dsh-modelops plan DESIGN.json DIR
  dsh-modelops proof DIR light|strong RUN.json OUTPUT.json
  dsh-modelops import DIR light|strong RUN.json [--proof CHECKS.json]
  dsh-modelops report DIR [--current CURRENT_DESIGN.json]
  dsh-modelops trace SESSION.jsonl[.zstd] SOURCE RUN_ID [--prices PRICES.json] [--out SUMMARY.json]
  dsh-modelops simulate STUDY TASK.json [--strategy STRATEGY]
  dsh-modelops access STUDY CONTROL [--current DESIGN.json]
  dsh-modelops endpoint BASE_URL
  dsh-modelops review STUDY CONTROL [--strategy STRATEGY] [--current DESIGN.json]
  dsh-modelops activate CONTROL --confirm VERSION
  dsh-modelops status CONTROL
  dsh-modelops suspend CONTROL
  dsh-modelops compare CONTROL VERSION_A VERSION_B
  dsh-modelops receipt CONTROL RUN_ID
  dsh-modelops proof-run CONTROL RUN_ID EMPTY.json
  dsh-modelops accept CONTROL CHECKED.json
  dsh-modelops ledger CONTROL

Offline execution plans (v2, never activates Auto)
  dsh-modelops plans demo DIR [--scenario publishable|retain|insufficient]
  dsh-modelops plans init DESIGN.json DIR
  dsh-modelops plans template DIR OUTPUT.json [--offset N] [--limit N]
  dsh-modelops plans proof DIR RUN.json OUTPUT.json
  dsh-modelops plans check DIR RUN.json --proof CHECKED.json
  dsh-modelops plans import DIR RUN.json --proof CHECKED.json
  dsh-modelops plans report DIR

Dedicated DSH profile only
  dsh modelops catalog CONTROL
  dsh modelops preview CONTROL TASK.json
  dsh modelops shadow CONTROL TASK.json VERSION
  dsh modelops run CONTROL TASK.json --confirm PREVIEW_HASH < prompt.txt

Strategies are calibrated-pair (default), fixed-by-task, light or strong.
Only run enqueues a task. Simulation never authorizes a real call.

Results are local. Only profile creates a new isolated DSH profile. No existing profile is modified.
Use dsh-eval ${EVAL_VERSION} exports and DSH ${DSH_VERSIONS.join(' or ')} logical v4 logs.
A zero exit code means the command succeeded. Inspect gate.verdict in report.json.`

const spec = {
  demo: [1, 'scenario'],
  profile: [1],
  plan: [2],
  proof: [4],
  import: [3, 'proof'],
  report: [1, 'current'],
  trace: [3, 'prices', 'out'],
  simulate: [2, 'strategy'],
  access: [2, 'current'],
  endpoint: [1],
  review: [2, 'strategy', 'current'],
  activate: [1, 'confirm'],
  status: [1],
  suspend: [1],
  receipt: [2],
  'proof-run': [3],
  accept: [2],
  ledger: [1],
  compare: [3],
  catalog: [1],
  preview: [2],
  shadow: [3],
  run: [2, 'confirm'],
}
function traceText(file) {
  if (!file.endsWith('.zstd')) return readText(file)
  const st = lstatSync(file)
  check(st.isFile() && st.size <= 64 * 1024 * 1024, 'Invalid compressed log')
  return zstdDecompressSync(readFileSync(file), { maxOutputLength: 64 * 1024 * 1024 }).toString(
    'utf8',
  )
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
function parseCommand(command, args, commands = spec) {
  check(Object.hasOwn(commands, command), 'Unknown command. Use --help.')
  const [n, ...options] = commands[command]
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
  return { p, v }
}
function planCommand([command, ...args]) {
  if (!command || ['help', '--help', '-h'].includes(command)) return help
  const {
    p: [dir, input, out],
    v,
  } = parseCommand(command, args, {
    demo: [1, 'scenario'],
    init: [2],
    template: [2, 'offset', 'limit'],
    proof: [3],
    check: [2, 'proof'],
    import: [2, 'proof'],
    report: [1],
  })
  if (command === 'init') {
    const m = initializeExecution(input, readJson(dir))
    return {
      manifestId: m.manifestId,
      allocations: m.allocations.length,
      directory: resolve(input),
    }
  }
  if (command === 'template' || command === 'proof') {
    const plan = openExecution(dir)
    for (const n of Object.values(v)) check(/^\d+$/.test(n), 'Expected a decimal offset or limit')
    const value =
      command === 'template'
        ? runTemplate(plan, {
            offset: Number(v.offset ?? 0),
            limit: v.limit === undefined ? undefined : Number(v.limit),
          })
        : planProofTemplate(plan, readJson(input))
    const body = json(value)
    check(
      Buffer.byteLength(body) <= 64 * 1024 * 1024,
      'Template exceeds 64 MiB. Split trials with plans template --offset and --limit.',
    )
    saveNew(out ?? input, body)
    return {
      path: resolve(out ?? input),
      trials: value.trials.length,
      message: 'Template only. Collect independent evidence before importing.',
    }
  }
  if (command === 'import' || command === 'check') {
    check(v.proof, 'Execution imports require --proof CHECKED.json')
    const ingest = command === 'check' ? checkExecution : ingestExecution
    return ingest(dir, readJson(input), readJson(v.proof))
  }
  const { report: r, destination } =
    command === 'demo' ? demoExecution(dir, v.scenario) : generateExecution(dir)
  return {
    verdict: r.gate.verdict,
    reason: r.gate.reason,
    kind: r.kind,
    complete: r.audit.complete,
    allocated: r.audit.allocated,
    activatable: false,
    configurationChanged: false,
    html: resolve(destination, 'report.html'),
    json: resolve(destination, 'report.json'),
  }
}

export function main(argv) {
  const [command, ...args] = argv
  if (command === '--version') return manifest.version
  if (command === 'plans') return planCommand(args)
  if (!command || ['--help', '-h', 'help'].includes(command)) return help
  const { p, v } = parseCommand(command, args)
  const [dir, arm, input, out] = p
  switch (command) {
    case 'simulate':
      return simulate(dir, readJson(arm, limit), v.strategy)
    case 'access':
      return initializeAccess(dir, arm, v.current)
    case 'endpoint':
      return { endpointSha256: endpointHash(dir) }
    case 'review':
      return review(dir, arm, v.strategy, v.current)
    case 'activate':
      return activate(dir, v.confirm)
    case 'status':
      return status(dir)
    case 'suspend':
      return suspend(dir)
    case 'receipt':
      return inspectReceipt(dir, arm)
    case 'proof-run': {
      saveNew(input, json(acceptanceTemplate(dir, arm)))
      return { path: resolve(input), message: 'Independent verification required.' }
    }
    case 'accept':
      return importAcceptance(dir, readJson(arm, limit))
    case 'ledger':
      return ledger(dir)
    case 'compare':
      return compareVersions(dir, arm, input)
    case 'catalog':
    case 'preview':
    case 'shadow':
    case 'run':
      throw new Error('Use dsh modelops in the dedicated DSH profile')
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
function failure(error) {
  const message =
    error instanceof TypeError && !error.code ? 'Invalid structured input' : error.message
  process.stderr.write(
    'dsh-modelops: ' + message.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').slice(0, 320) + '\n',
  )
  return 1
}
export function execute(args) {
  try {
    const value = main(args)
    process.stdout.write(typeof value === 'string' ? value + '\n' : json(value))
    return 0
  } catch (error) {
    return failure(error)
  }
}

export async function executeHost(ctx, argv) {
  const [command, ...args] = argv
  if (!['catalog', 'preview', 'shadow', 'run'].includes(command)) return execute(argv)
  try {
    const {
      p: [dir, file, version],
      v,
    } = parseCommand(command, args)
    const { createHost } = await import('./host.mjs')
    const host = await createHost(ctx)
    let result
    if (command === 'catalog') result = host.catalog(loadAccess(dir))
    else {
      const task = readJson(file, limit)
      if (command === 'preview') result = preview(dir, task, host.catalog)
      if (command === 'shadow') result = shadow(dir, task, host.catalog, version)
      if (command === 'run') {
        check(v.confirm, 'Supply --confirm from the preview command')
        const ctl = new AbortController()
        const abort = () => ctl.abort()
        process.once('SIGINT', abort)
        process.once('SIGTERM', abort)
        try {
          result = await runTask(
            dir,
            task,
            v.confirm,
            await readPrompt(process.stdin),
            host,
            ctl.signal,
          )
        } finally {
          process.off('SIGINT', abort)
          process.off('SIGTERM', abort)
        }
      }
    }
    process.stdout.write(json(result))
    return command === 'run' && !result.ok ? 2 : 0
  } catch (error) {
    return failure(error)
  }
}
