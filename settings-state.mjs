let receipt = true
export function setReceipt(value) { receipt = value !== false }
export function receiptEnabled() { return receipt }
