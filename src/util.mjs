import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync, mkdirSync, lstatSync } from 'node:fs'
import { dirname } from 'node:path'

export function check(condition, message) {
  if (!condition) throw new Error(message)
}
export const hash = (text) => createHash('sha256').update(text).digest('hex')
export const record = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
export const count = (n) => Number.isSafeInteger(n) && n >= 0
export const money = (n) => Number.isFinite(n) && n >= 0 && n <= 1e9
export const digest = (s) => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s)
export function id(value, label = 'id') {
  check(
    typeof value === 'string' &&
      /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,95}$/.test(value) &&
      !Object.hasOwn(Object.prototype, value),
    'Invalid ' + label,
  )
  return value
}
export function canonical(value) {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']'
  if (record(value))
    return (
      '{' +
      Object.keys(value)
        .sort()
        .map((key) => JSON.stringify(key) + ':' + canonical(value[key]))
        .join(',') +
      '}'
    )
  check(value !== undefined && (typeof value !== 'number' || Number.isFinite(value)), 'Invalid data')
  return JSON.stringify(value)
}
export const fingerprint = (value) => hash(canonical(value))
export const json = (value) => JSON.stringify(value, null, 2) + '\n'
export function readText(path, max = 64 * 1024 * 1024) {
  const stat = lstatSync(path)
  check(stat.isFile() && stat.size <= max, 'Expected a regular file within the size limit')
  return readFileSync(path, 'utf8')
}
export function parse(text) {
  try {
    return JSON.parse(text)
  } catch {
    throw new Error('Invalid JSON input')
  }
}
export const readJson = (path, max) => parse(readText(path, max))
export const ensureDir = (dir) => mkdirSync(dir, { recursive: true, mode: 0o700 })
export function saveNew(path, text) {
  ensureDir(dirname(path))
  writeFileSync(path, text, { flag: 'wx', mode: 0o600 })
}
