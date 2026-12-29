/** Fork (BAD-2208): `--pairing-expiry` as typed; '' (refused later) without a value, null when absent. */
export function getServePairingExpiry(flags: Map<string, string | boolean>): string | null {
  const value = flags.get('pairing-expiry')
  return typeof value === 'string' ? value : value === undefined ? null : ''
}
