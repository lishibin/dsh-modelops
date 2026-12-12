import { sumLines } from './arithmetic.mjs'
export const tests = [
  (fn) =>
    fn([
      { qty: 2, cents: 25 },
      { qty: 3, cents: 30 },
    ]) === 140,
  (fn) => fn([]) === 0,
]
export const total = sumLines
export const invoice = sumLines
export const discount = (cents, percent) => Math.round((cents * percent) / 100)
