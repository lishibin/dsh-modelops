import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { isolated, root } from './host-env.mjs'

const dir = mkdtempSync(join(tmpdir(), 'modelops-pack-'))
try {
  const { run, env } = isolated(dir)
  const npm = (cwd, ...args) =>
    execFileSync('npm', args, {
      cwd,
      env: {
        ...env,
        npm_config_offline: 'true',
        npm_config_ignore_scripts: 'true',
        npm_config_loglevel: 'error',
      },
      encoding: 'utf8',
      timeout: 60000,
    })
  const [pack] = JSON.parse(npm(root, 'pack', '--json', '--pack-destination', dir))
  assert(
    pack.files.every(
      (f) => !/(^|\/)(node_modules|test|scripts|artifacts|\.lab)(\/|$)/.test(f.path),
    ),
  )
  for (const file of [
    'package.json',
    'cordis.patch.yml',
    'src/cli.mjs',
    'src/plugin.mjs',
    'LICENSE',
  ])
    assert(
      pack.files.some((f) => f.path === file),
      'File missing from tarball: ' + file,
    )
  npm(
    dir,
    'install',
    '--no-save',
    '--no-audit',
    '--no-fund',
    '--prefix',
    dir,
    join(dir, pack.filename),
  )
  const bin = join(dir, 'node_modules', '.bin', 'dsh-modelops')
  const cli = (...args) =>
    JSON.parse(execFileSync(bin, args, { cwd: dir, env, encoding: 'utf8', timeout: 30000 }))
  const profile = cli('profile', 'only-this-home')
  env.DSH_HOME = profile.home
  const dshResult = JSON.parse(run('modelops', 'demo', 'sample', '--scenario', 'retain'))
  assert.equal(dshResult.verdict, 'retain')
  const viaCli = cli('report', 'sample')
  assert.equal(resolve(dshResult.json), resolve(viaCli.json))
  const report = JSON.parse(readFileSync(dshResult.json, 'utf8'))
  assert.equal(report.gate.bestStatic, 'light')
  assert.equal(report.package.activatable, false)
  const plans = cli('plans', 'demo', 'experiment')
  assert.equal(plans.verdict, 'review')
  assert.equal(plans.activatable, false)
  const experiment = JSON.parse(run('modelops', 'plans', 'report', 'experiment'))
  assert.equal(plans.json, experiment.json)
  assert.equal(experiment.configurationChanged, false)
  assert(existsSync(plans.html))
  const task = join(dir, 'node_modules', 'dsh-modelops', 'examples', 'task.json')
  const simulation = cli('simulate', 'sample', task)
  assert.equal(simulation.executable, false)
  assert.equal(simulation.requested, 'light')
  assert.equal(simulation.kind, 'fixture')
  assert.equal(JSON.parse(run('modelops', 'simulate', 'sample', task)).requested, 'light')
  assert.equal(pack.version, JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version)
  assert(existsSync(viaCli.html))
  assert(!existsSync(join(dir, '.dsh')))
  console.log(
    'Packed CLI and isolated DSH app agree. ' +
      pack.files.length +
      ' files, ' +
      pack.unpackedSize +
      ' bytes.',
  )
} finally {
  rmSync(dir, { recursive: true, force: true })
}
