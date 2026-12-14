import { strict as assert } from 'node:assert'
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { isolated, root, requiredHost } from './host-env.mjs'

const home = mkdtempSync(join(tmpdir(), 'modelops-market-'))
const receipt = join(home, 'active.json')
const patch = join(home, 'probe.yml')
const probe = join(home, 'probe.mjs')
const indexUrl = 'https://raw.githubusercontent.com/lishibin/dsh-modelops/main/market/index.json'

async function boot(env) {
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
        assert.equal(JSON.parse(readFileSync(receipt, 'utf8')).bind, true)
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
  const { parseMarketIndex, marketInstallTarget } = await import(
    pathToFileURL(createRequire(env.DSH_TEST_BIN).resolve('@deepseek-ai/dsh-plugin-market-index')).href
  )
  const local = readFileSync(join(root, 'market/index.json'), 'utf8')
  const index = parseMarketIndex(JSON.parse(local), indexUrl)
  const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  assert.equal(index.plugins.length, 1)
  const [plugin] = index.plugins
  const [version] = plugin.versions
  assert.equal(plugin.name, 'dsh-modelops')
  // Development candidates must keep the public index pinned to the stable
  // package shown in the installation guide until a release is published.
  if (manifest.version.includes('-')) {
    const readme = readFileSync(join(root, 'README.md'), 'utf8')
    const spec = readme.match(/^dsh plugin --profile web add dsh-modelops@(\d+\.\d+\.\d+)$/m)
    assert.equal(version.version, spec?.[1])
  } else {
    assert.equal(version.version, manifest.version)
  }
  assert.equal(version.engines.dsh, requiredHost)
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
    assert.equal(published.engines.dsh, requiredHost)
    assert.deepEqual(published.dsh.bundle, manifest.dsh.bundle)
    assert.equal(version.publishTimestamp, Math.floor(Date.parse(info.time[version.version]) / 1000))
  }
  if (process.argv.includes('--install')) {
    env.npm_config_registry = target.registry
    env.npm_config_ignore_scripts = 'true'
    const dump = () => run('web', '--dump-config').includes('id: dsh-modelops')
    assert.equal(dump(), false)
    run('plugin', '--profile', 'web', 'add', target.spec)
    assert.equal(dump(), true)
    writeFileSync(probe, `
import { writeFileSync } from 'node:fs'
export const name = 'modelops-activation-probe'
export const inject = ['modelOps']
export function apply(ctx) {
  const bind = typeof ctx.modelOps.bind === 'function'
  writeFileSync(${JSON.stringify(receipt)}, JSON.stringify({ bind }))
}
`)
    const source = JSON.stringify(pathToFileURL(probe).href)
    writeFileSync(patch, `- insert:\n    - id: modelops-activation-probe\n      name: ${source}\n`)
    await boot(env)
    rmSync(receipt)
    await boot(env)
    run('plugin', '--profile', 'web', 'remove', plugin.name)
    assert.equal(dump(), false)
    console.log('Web profile install, service activation, HTTP 200, restart and removal verified.')
  }
  console.log('Market index OK', requiredHost, target.spec)
} finally {
  rmSync(home, { recursive: true, force: true })
}
