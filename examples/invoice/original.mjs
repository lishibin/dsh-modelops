// Baseline cents-only invoice project. The discount currently rounds down.
export const total = (items) => items.reduce((sum, item) => sum + item.cents * item.qty, 0)
export const discount = (cents, percent) => Math.floor((cents * percent) / 100)
export const invoice = (items) => items.reduce((sum, item) => sum + item.cents * item.qty, 0)
export const tests = []
