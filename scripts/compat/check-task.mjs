import { readFileSync, writeFileSync } from 'node:fs'
import { verifyExample } from '../../examples/invoice/checks.mjs'
import * as good from '../../examples/invoice/solution.mjs'
import * as bad from '../../examples/invoice/negative.mjs'

if (process.env.MODELOPS_COMPAT !== 'isolated') throw new Error('Run npm run smoke:paired')
const task = process.argv[2]
const variant = readFileSync('variant', 'utf8')
const passed = verifyExample(task, variant === 'solution' ? good : bad)
const wallMs = Date.now() - Number(readFileSync('started', 'utf8'))
writeFileSync('verified.json', JSON.stringify({ passed, wallMs, checked: true }), { flag: 'wx' })
if (!passed) process.exitCode = 1
