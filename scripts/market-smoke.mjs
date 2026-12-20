import { strict as assert } from 'node:assert'
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { isolated, root, requiredHost } from './host-env.mjs'
import { DSH_VERSIONS } from '../src/plan.mjs'

const home = mkdtempSync(join(tmpdir(), 'modelops-market-'))
const receipt = join(home, 'active.json')
const patch = join(home, 'probe.yml')
const probe = join(home, 'probe.mjs')
const indexUrl = 'https://raw.githubusercontent.com/lishibin/dsh-modelops/main/market/index.json'

async function boot(env, installed) {
  const server = spawn(
    process.execPath,
    [env.DSH_TEST_BIN, 'web', '--patch', patch, '--no-open', '--port', '0'],
    { cwd: home, env, stdio: ['ignore', 'pipe', 'pipe'] },
  )
  let output = ''
  let error
  server.on('error', (e) => { error = e })
  for (const stream of [server.stdout, server.stderr]) {
    stream.on('data', (data) => { output += data })
  }
  const closed = new Promise((resolve) => server.once('close', resolve))
  try {
    for (let attempt = 0; attempt < 240; attempt++) {
      if (error) throw error
      if (server.exitCode !== null) throw Error('DSH Web stopped during startup')
      const local = output.match(/dsh web: (http:\/\/127\.0\.0\.1:\d+\/\?token=\S+)/)
      if (local && existsSync(receipt)) {
        assert.deepEqual(JSON.parse(readFileSync(receipt, 'utf8')), {
          bind: true,
          bindPlan: installed !== '0.2.0',
        })
        const login = await fetch(local[1], { redirect: 'manual', signal: AbortSignal.timeout(5000) })
        const cookie = login.headers.get('set-cookie')?.split(';')[0]
        await login.body?.cancel()
        const page = await fetch(new URL('/', local[1]), {
          headers: cookie ? { cookie } : {}, redirect: 'manual', signal: AbortSignal.timeout(5000),
        })
        assert.equal(page.status, 200)
        await page.arrayBuffer()
        return
      }
      await delay(250)
    }
    throw Error('Timed out waiting for Web and ctx.modelOps.bind')
  } finally {
    server.kill('SIGTERM')
    const force = setTimeout(() => server.kill('SIGKILL'), 5000)
    await closed
    clearTimeout(force)
  }
}

try {
  const { env, run } = isolated(home)
  const host = createRequire(env.DSH_TEST_BIN)
  const { parseMarketIndex, marketInstallTarget } = await import(
    pathToFileURL(host.resolve('@deepseek-ai/dsh-plugin-market-index')).href
  )
  // Use the host's own prerelease rules. No version exemptions.
  const { evaluatePluginCompatibility } = await import(
    pathToFileURL(host.resolve('@deepseek-ai/dsh-app-boot')).href
  )
  const local = readFileSync(join(root, 'market/index.json'), 'utf8')
  const index = parseMarketIndex(JSON.parse(local), indexUrl)
  const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  const args = process.argv.slice(2)
  const archive = args[0] === '--archive' ? resolve(args[1] ?? '') : null
  if (archive) {
    assert.equal(args.length, 2, 'Use --archive <local.tgz> on its own')
    assert.equal(basename(archive), manifest.name + '-' + manifest.version + '.tgz')
    assert(existsSync(archive))
  } else {
    assert(args.every((arg) => ['--install', '--published'].includes(arg)))
  }
  assert.equal(index.plugins.length, 1)
  const [plugin] = index.plugins
  const [version] = plugin.versions
  assert.equal(plugin.name, 'dsh-modelops')
  // A GitHub release can precede npm. The market guide pins an available npm
  // version. A pinned root README must agree with it, including during development.
  const installLine = /^dsh plugin --profile web add dsh-modelops(?:@(\d+\.\d+\.\d+))?$/m
  const pin = readFileSync(join(root, 'market/README.md'), 'utf8').match(installLine)
  const spec = readFileSync(join(root, 'README.md'), 'utf8').match(installLine)
  assert.equal(version.version, pin?.[1])
  assert(spec, 'Missing Web install command in README')
  if (spec[1]) assert.equal(version.version, spec[1])
  if (!archive && manifest.version !== version.version && !manifest.version.includes('-')) {
    assert(!spec[1], 'Pin only after the npm version is available')
    assert(readFileSync(join(root, 'README.md'), 'utf8').includes(plugin.name + '-' + manifest.version + '.tgz'))
  }
  for (const v of DSH_VERSIONS) assert.equal(evaluatePluginCompatibility(manifest, {}, v), undefined)
  for (const v of ['0.2.2-rc.4', '0.4.0-alpha.1', '0.4.0']) {
    assert(evaluatePluginCompatibility(manifest, {}, v), 'Unexpectedly supports ' + v)
  }
  if (!archive) {
    const entry = { name: plugin.name, version: version.version, engines: version.engines }
    assert.equal(evaluatePluginCompatibility(entry, {}, requiredHost), undefined)
    if (manifest.version === version.version) assert.equal(version.engines.dsh, manifest.engines.dsh)
  }
  assert.equal(plugin.icon, new URL('icon.png', indexUrl).href)
  assert.ok(existsSync(join(root, 'market/icon.png')))
  const screenshots = JSON.parse(readFileSync(join(root, 'screenshots.json'), 'utf8'))
  assert.ok(Array.isArray(screenshots) && screenshots.length >= 1 && screenshots.length <= 8)
  assert.equal(new Set(screenshots).size, screenshots.length)
  for (const file of screenshots) {
    assert.match(file, /^market\/[a-z0-9-]+\.png$/)
    assert.equal(readFileSync(join(root, file)).subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
  }
  const expected = { spec: 'dsh-modelops@' + version.version, registry: 'https://registry.npmjs.org/' }
  const target = marketInstallTarget(plugin.name, version)
  assert.deepEqual(target, expected)
  if (process.argv.includes('--published')) {
    const read = async (url) => {
      const r = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(20000) })
      assert.ok(r.ok, 'Failed to fetch ' + url)
      return r
    }
    const remote = await read(indexUrl)
    assert.deepEqual(await remote.json(), JSON.parse(local))
    const icon = await read(plugin.icon)
    assert.deepEqual(Buffer.from(await icon.arrayBuffer()), readFileSync(join(root, 'market/icon.png')))
    const gallery = new URL('../screenshots.json', indexUrl)
    assert.deepEqual(await (await read(gallery)).json(), screenshots)
    for (const file of screenshots) {
      const image = await read(new URL(file, gallery))
      assert.deepEqual(Buffer.from(await image.arrayBuffer()), readFileSync(join(root, file)))
    }
    const info = await (await read(new URL(plugin.name, target.registry))).json()
    const published = info.versions[version.version]
    assert.equal(published.engines.dsh, version.engines.dsh)
    assert.deepEqual(published.dsh.bundle, manifest.dsh.bundle)
    assert.equal(version.publishTimestamp, Math.floor(Date.parse(info.time[version.version]) / 1000))
  }
  if (archive || args.includes('--install')) {
    env.npm_config_registry = target.registry
    env.npm_config_ignore_scripts = 'true'
    if (archive) env.npm_config_offline = 'true'
    const dump = () => run('web', '--dump-config').includes('id: dsh-modelops')
    assert.equal(dump(), false)
    run('plugin', '--profile', 'web', 'add', archive ?? target.spec)
    assert.equal(dump(), true)
    const [profile] = JSON.parse(run('plugin', '--profile', 'web', 'list', '--json', '--depth=0'))
    const installed = profile.dependencies[plugin.name].version
    assert.equal(installed, archive ? manifest.version : version.version)
    writeFileSync(probe, `
import { writeFileSync } from 'node:fs'
export const name = 'modelops-activation-probe'
export const inject = ['modelOps']
export function apply(ctx) {
  const bind = typeof ctx.modelOps.bind === 'function'
  const bindPlan = typeof ctx.modelOps.bindPlan === 'function'
  writeFileSync(${JSON.stringify(receipt)}, JSON.stringify({ bind, bindPlan }))
}
`)
    const source = JSON.stringify(pathToFileURL(probe).href)
    writeFileSync(patch, `- insert:\n    - id: modelops-activation-probe\n      name: ${source}\n`)
    await boot(env, installed)
    rmSync(receipt)
    await boot(env, installed)
    run('plugin', '--profile', 'web', 'remove', plugin.name)
    assert.equal(dump(), false)
    console.log('Web profile install, service activation, HTTP 200, restart and removal verified.', installed)
  }
  console.log(archive ? 'Local archive OK' : 'Market index OK', requiredHost, archive ? basename(archive) : target.spec)
} finally {
  rmSync(home, { recursive: true, force: true })
}
