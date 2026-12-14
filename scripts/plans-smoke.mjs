// Run from a checkout of DSH ModelOps. No provider credentials or user profile.
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isolated, requiredHost, url } from './host-env.mjs'

const home = mkdtempSync(join(tmpdir(), 'modelops-roles-'))
try {
  const { env, run } = isolated(home)
  env.npm_config_offline = 'true'
  env.npm_config_ignore_scripts = 'true'
  env.MODELOPS_ROLE_RECEIPT = join(home, 'probe.json')
  const patch = join(home, 'probe.yml')
  const disabled = [
    'headless-runner',
    'session-title-llm',
    'tool-subagent',
    'tool-subagent-fork',
    'tool-subagent-control',
    'tool-agent-team',
    'tool-workflow',
  ]
  const inserted = [
    ['dsh-modelops', url('src/plugin.mjs')],
    ['role-probe', new URL('./plans-probe.mjs', import.meta.url).href],
  ]
  writeFileSync(
    patch,
    disabled.map((id) => '- id: ' + id + '\n  disabled: true\n').join('') +
      '- insert:\n' +
      inserted
        .map(([id, path]) => '    - id: ' + id + '\n      name: ' + JSON.stringify(path) + '\n')
        .join(''),
    { mode: 0o600 },
  )
  run('headless', '--patch', patch, 'offline-role-probe')
  const receipt = JSON.parse(readFileSync(env.MODELOPS_ROLE_RECEIPT, 'utf8'))
  const plans = Object.fromEntries(receipt.plans.map((p) => [p.arm, p]))
  for (const arm of ['strong', 'light', 'teamStrong', 'teamLight']) {
    const team = arm.startsWith('team')
    assert.equal(plans[arm].sessions, team ? 3 : 1)
    assert.equal(plans[arm].calls, team ? 4 : 1)
  }
  assert(plans.late.gaps.includes('SESSION_GAP'))
  assert.equal(receipt.mockCalls, 13)
  assert.equal(receipt.complete, 4)
  assert.equal(receipt.verdict, 'insufficient')
  console.log(
    'DSH ' +
      requiredHost +
      ' · 4 arms reconciled, 13 mock calls, late delivery rejected, no live activation.',
  )
} finally {
  rmSync(home, { recursive: true, force: true })
}
