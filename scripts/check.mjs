import { readdirSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { root } from './host-env.mjs'

for (const dir of ['scripts', 'src', 'test', 'examples']) {
  for (const file of readdirSync(join(root, dir), { recursive: true })) {
    if (!file.endsWith('.mjs') || file.includes('node_modules')) continue
    execFileSync(process.execPath, ['--check', join(root, dir, file)], { stdio: 'inherit' })
  }
}
await import('../src/index.mjs')
console.log('Module syntax and public imports OK')
