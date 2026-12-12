export const line = (item) => item.cents * item.qty
export const sumLines = (items) => items.reduce((sum, item) => sum + line(item), 0)
