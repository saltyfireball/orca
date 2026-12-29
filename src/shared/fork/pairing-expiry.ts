// BAD-2208 (FORK.md "A pairing link from a headless server ends"): `--pairing-expiry <time|none>`.
const UNIT_MS = { m: 60_000, h: 60 * 60_000, d: 24 * 60 * 60_000 }
const MAX_EXPIRY_MS = 365 * UNIT_MS.d

export const DEFAULT_PAIRING_EXPIRY_MS = 24 * UNIT_MS.h

/** How long an unused link lasts; null for none, undefined when the text is not a time. */
export function parsePairingExpiry(text: string): number | null | undefined {
  if (text === 'none') {
    return null
  }
  const [, count, unit] = /^([1-9]\d{0,5})([mhd])$/.exec(text) ?? []
  if (unit !== 'm' && unit !== 'h' && unit !== 'd') {
    return undefined
  }
  const ms = Number(count) * UNIT_MS[unit]
  return ms <= MAX_EXPIRY_MS ? ms : undefined
}

export function pairingExpiryError(text: string | null | undefined): string | null {
  return text == null || parsePairingExpiry(text) !== undefined
    ? null
    : `--pairing-expiry expects a time such as 30m, 24h or 7d (up to 365d), or none; got ${text || "''"}.`
}
