import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { strict as assert } from 'node:assert'
import { isolated, requiredHost, root, url } from './host-env.mjs'

const home = mkdtempSync(join(tmpdir(), 'modelops-p0-'))
try {
  const { env, run } = isolated(home)
  env.MODELOPS_RESULT = join(home, 'receipt.json')
  const patch = join(home, 'probe.yml')
  const rows = [
    ['recorder', 'scripts/recording-adapter.mjs'],
    ['modelops-p0', 'scripts/host-probe.mjs'],
  ]
  if (process.argv.includes('--bundle')) {
    env.npm_config_offline = 'true'
    env.npm_config_ignore_scripts = 'true'
    const before = run('headless', '--dump-config')
    assert(!before.includes('dsh-modelops'))
    run('plugin', '--profile', 'headless', 'add', root)
    assert(run('headless', '--dump-config').includes('id: dsh-modelops'))
  } else rows.unshift(['dsh-modelops', 'src/plugin.mjs'])
  const yaml =
    ['headless-runner', 'session-title-llm']
      .map((id) => '- id: ' + id + '\n  disabled: true\n')
      .join('') +
    '- insert:\n' +
    rows
      .map(([id, file]) => '    - id: ' + id + '\n      name: ' + JSON.stringify(url(file)) + '\n')
      .join('')
  writeFileSync(patch, yaml)
  run('headless', '--patch', patch, 'local-modelops-probe')
  const result = JSON.parse(readFileSync(env.MODELOPS_RESULT, 'utf8'))
  assert.equal(result.calls, 4)
  assert.equal(result.pair.length, 2)
  assert(result.manual.manualPreserved && result.resumeRejected)
  assert(!JSON.stringify(result).includes('fixture-response'))
  if (process.argv.includes('--bundle')) {
    run('plugin', '--profile', 'headless', 'remove', 'dsh-modelops')
    assert(!run('headless', '--dump-config').includes('dsh-modelops'))
    console.log('Fresh profile: bundle install, activation and removal verified.')
  }
  console.log(
    JSON.stringify({
      host: requiredHost,
      calls: result.calls,
      concurrent: result.pair.map((p) => p.backend),
      manual: result.manual.manualPreserved,
      cancelled: result.cancelled.terminal,
      resumeRejected: true,
      events: result.pair.map((p) => p.attempts.length),
    }),
  )
} finally {
  rmSync(home, { recursive: true, force: true })
}
