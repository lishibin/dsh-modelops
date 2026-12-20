import { spawnSync } from 'node:child_process'
import { realpathSync, existsSync } from 'node:fs'
import { delimiter, join, resolve } from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { strict as assert } from 'node:assert'
import { DSH_VERSION, DSH_VERSIONS } from '../src/plan.mjs'

export const root = fileURLToPath(new URL('../', import.meta.url))
export const url = (path) => pathToFileURL(resolve(root, path)).href
export const requiredHost = process.env.DSH_TEST_VERSION ?? DSH_VERSION
assert(DSH_VERSIONS.includes(requiredHost), 'Unsupported test host')

export function isolated(home) {
  const launcher =
    process.env.DSH_BIN ||
    process.env.PATH.split(delimiter)
      .map((dir) => join(dir, 'dsh'))
      .find((file) => existsSync(file))
  assert(launcher, 'Set DSH_BIN to an installed @deepseek-ai/dsh launcher')
  const env = {
    PATH: process.env.PATH,
    HOME: home,
    DSH_HOME: join(home, 'dsh'),
    DSH_TELEMETRY_MODE: 'DISABLED',
    NO_COLOR: '1',
    DSH_TEST_BIN: realpathSync(launcher),
    DSH_TEST_VERSION: requiredHost,
    TMPDIR: home,
    LANG: 'en_US.UTF-8',
    NPM_CONFIG_USERCONFIG: join(home, 'empty.npmrc'),
  }
  const run = (...args) => {
    const child = spawnSync(process.execPath, [env.DSH_TEST_BIN, ...args], {
      cwd: home,
      env,
      encoding: 'utf8',
      timeout: 90000,
      maxBuffer: 4 * 1024 * 1024,
    })
    if (child.error) throw child.error
    assert.equal(child.status, 0, 'DSH failed: ' + (child.stderr + child.stdout).slice(-2500))
    return child.stdout
  }
  assert.equal(run('--version').trim(), requiredHost, 'Host compatibility is pinned')
  return { env, run }
}
