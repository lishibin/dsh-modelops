// An undiscriminating test, an over-correction, and a superficial refactor.
export const tests = [(fn) => fn([]) === 0]
export const discount = (cents, percent) => Math.ceil((cents * percent) / 100)
export const invoice = (items) => items.reduce((sum, item) => sum + item.qty * item.cents, 0)
