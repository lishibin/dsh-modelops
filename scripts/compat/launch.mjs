// This fixture-only launcher keeps DSH's default approval policy. The old
// eval overlay and its legacy file discovery are incompatible with v4 logs.
import { spawnSync } from 'node:child_process'
import { join, resolve } from 'node:path'
import { copyFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs'
import { fixtureTasks } from '../../examples/invoice/checks.mjs'
import assert from 'node:assert/strict'

const [patch, ...args] = process.argv.slice(2)
assert.equal(args[0], '--profile')
assert.equal(args[1], 'headless')
assert.equal(args[2], '--patch')
const task = args[4]
assert(task === 'local fixture' || fixtureTasks.includes(task))
assert.equal(realpathSync(process.env.DSH_HOME), realpathSync(resolve('..', 'dsh-home')))
const env = { ...process.env }
if (task !== 'local fixture') env.MODELOPS_FIXTURE_TASK = task
writeFileSync('started', String(Date.now()), { flag: 'wx' })
const child = spawnSync(
  process.execPath,
  [process.env.DSH_TEST_BIN, '--profile', 'headless', '--patch', patch, task],
  { env, encoding: 'utf8', timeout: 45000 },
)
if (child.status !== 0) process.stderr.write(child.stderr?.slice(-1000) ?? '')
assert.equal(child.status, 0)
if (task !== 'local fixture') {
  const variant = child.stdout.trim()
  assert(['solution', 'negative'].includes(variant))
  writeFileSync('variant', variant, { flag: 'wx' })
}
const root = process.env.DSH_HOME
const files = readdirSync(root, { recursive: true, withFileTypes: true }).filter(
  (e) => e.isFile() && e.name === 'session.v4.jsonl',
)
assert.equal(files.length, 1)
copyFileSync(join(files[0].parentPath, files[0].name), join(root, 'session.jsonl'))
