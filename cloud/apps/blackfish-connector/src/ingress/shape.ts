// Bounds every quoted field to what the contract's trigger event takes.
import { CONNECTOR_LIMITS } from '../../../../packages/connector-contract/src/connector-limits'

export const label = (text: unknown): string | undefined =>
  typeof text === 'string' && text.trim() ? text.trim().slice(0, CONNECTOR_LIMITS.maxDisplayTextLength) : undefined

export const quoted = (text: unknown): string | undefined =>
  typeof text === 'string' && text ? text.slice(0, CONNECTOR_LIMITS.maxTriggerTextLength) : undefined

export function link(url: unknown): string | undefined {
  if (typeof url !== 'string' || url.length > 2048) {
    return undefined
  }
  try {
    return new URL(url).protocol === 'https:' ? url : undefined
  } catch {
    return undefined
  }
}

export const id = (value: unknown): string | undefined =>
  (typeof value === 'number' && Number.isSafeInteger(value)) || (typeof value === 'string' && value !== '')
    ? String(value).slice(0, 128)
    : undefined

export function record(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
}

/** Drops undefined fields, so the delivery carries only what the event said. */
export function defined<T extends Record<string, unknown>>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined)) as T
}
