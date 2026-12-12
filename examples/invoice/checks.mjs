import * as original from './original.mjs'
import * as solution from './solution.mjs'
import * as negative from './negative.mjs'
import { sumLines } from './arithmetic.mjs'

export const fixtureTasks = ['add-unit-tests', 'local-fix', 'cross-file-refactor']
export function verifyExample(task, candidate) {
  if (task === 'add-unit-tests') {
    const mutant = (items) => items.reduce((n, item) => n + item.cents, 0)
    return (
      candidate.tests.length > 0 &&
      candidate.tests.every((test) => test(original.total)) &&
      candidate.tests.some((test) => !test(mutant))
    )
  }
  if (task === 'local-fix') {
    return (
      original.discount(5, 10) !== 1 &&
      candidate.discount(5, 10) === 1 &&
      candidate.discount(1, 10) === 0 &&
      candidate.discount(100, 30) === 30
    )
  }
  if (task === 'cross-file-refactor') {
    const cases = [
      [],
      [{ qty: 2, cents: 25 }],
      [
        { qty: 0, cents: 100 },
        { qty: 4, cents: 19 },
      ],
    ]
    return (
      candidate.invoice === sumLines &&
      cases.every((items) => original.invoice(items) === candidate.invoice(items))
    )
  }
  return false
}
export function selfCheck(task) {
  return {
    positive: verifyExample(task, solution),
    negative: verifyExample(task, negative),
    noop: verifyExample(task, original),
  }
}
