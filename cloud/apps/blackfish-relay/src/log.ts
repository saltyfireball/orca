// What the relay Worker logs (BAD-1930): kept apart from index.ts so a test can import it alone.

export type RelayLogKind = 'assign' | 'host' | 'phone' | 'data'

/** The kind of request worth a log line, or null (health, resolve, admin and anything else). */
export function relayLogKind(method: string, pathname: string): RelayLogKind | null {
  if (method === 'POST' && pathname === '/v1/assign') { return 'assign' }
  if (pathname === '/v1/host/control') { return 'host' }
  if (/^\/v1\/connect\/[^/]+$/.test(pathname)) { return 'phone' }
  if (/^\/v1\/host\/data\/[^/]+$/.test(pathname)) { return 'data' }
  return null
}

/**
 * One JSON line: the kind, the answer status and whether a socket was relayed (101, the upgrade
 * went through). Never the URL, host id, headers or token.
 */
export function relayLogLine(kind: RelayLogKind, status: number): string {
  return JSON.stringify({ event: 'blackfish_relay', kind, status, relayed: status === 101 })
}
