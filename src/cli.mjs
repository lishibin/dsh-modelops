#!/usr/bin/env node
import { execute } from './commands.mjs'
process.exitCode = execute(process.argv.slice(2))
