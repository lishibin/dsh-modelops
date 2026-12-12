import { count, money, record } from './util.mjs'

export const buckets = ['input', 'cacheRead', 'cacheWrite', 'output']
export const priceFields = buckets.map((k) => k + 'UsdPerMTokens')
export const validPrices = (p) => record(p) && priceFields.every((k) => money(p[k]))
export function tokens(usage) {
  if (!record(usage)) return null
  const { inputTokens, outputTokens, cacheReadTokens = 0, cacheWriteTokens = 0 } = usage
  const parts = { inputTokens, cacheReadTokens, cacheWriteTokens, outputTokens }
  const values = Object.values(parts)
  if (!values.every(count)) return null
  const total = values.reduce((a, b) => a + b, 0)
  if (!count(total) || (usage.totalTokens !== undefined && total !== usage.totalTokens)) return null
  // reasoningTokens is already part of outputTokens.
  if (
    usage.reasoningTokens !== undefined &&
    (!count(usage.reasoningTokens) || usage.reasoningTokens > outputTokens)
  )
    return null
  return parts
}
export function sumTokens(items) {
  if (!items.length || items.some((t) => !t)) return null
  const result = { inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0 }
  for (const t of items) for (const key of Object.keys(result)) result[key] += t[key]
  return tokens(result)
}
export function costUsd(usage, prices) {
  const t = tokens(usage)
  if (!t || !validPrices(prices)) return null
  const result =
    buckets.reduce((sum, name, i) => sum + t[name + 'Tokens'] * prices[priceFields[i]], 0) / 1e6
  return money(result) ? result : null
}
