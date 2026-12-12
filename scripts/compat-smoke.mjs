import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { spawnSync } from 'node:child_process'
import assert from 'node:assert/strict'
import { isolated, root } from './host-env.mjs'

const home = mkdtempSync(join(tmpdir(), 'modelops-compat-'))
try {
  const { env } = isolated(home)
  env.MODELOPS_COMPAT = 'isolated'
  const script = process.argv.includes('--paired') ? 'paired.mjs' : 'native.mjs'
  const child = spawnSync(process.execPath, [join(root, 'scripts/compat', script)], {
    cwd: home,
    env,
    stdio: 'inherit',
    timeout: 300000,
  })
  if (child.error) throw child.error
  assert.equal(child.status, 0)
} finally {
  rmSync(home, { recursive: true, force: true })
}
