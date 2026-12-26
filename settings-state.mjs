import { setting } from './model-policy.mjs'

// The host passes volatile fields as signals; standalone integrations use plain values.
export function deliveryMode(config) {
  return setting(config?.delivery) === 'inline' ? 'inline' : 'background'
}

export function receiptEnabled(config) {
  return deliveryMode(config) === 'background' && setting(config?.receipt) === true
}
