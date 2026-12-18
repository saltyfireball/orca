// BAD-1922 (FORK.md "Plan entered from Full access asks before a tool that can write"): in Plan
// entered from Full access, WebFetch and WebSearch ask the person, since a URL or a query can carry
// the repository's secrets out. The owner may name hosts whose pages WebFetch reads unasked there.

export type ForkPlanModeWebSettings = {
  /** Fork (BAD-1922): hosts whose pages WebFetch reads unasked in Plan entered from Full access; a listed host covers its subdomains. WebSearch always asks. Unset asks for every page. */
  forkPlanModeWebHosts?: string[]
  /** Fork (BAD-1968): MCP servers, by their configured name, whose read-only tools run unasked in Plan entered from Full access. Unset lists none: a read-only tool of any server asks once per server per chat. */
  forkPlanModeLocalMcpServers?: string[]
}

const HOST =
  /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/

/** The listed hosts, lowercased, each a dotted name; anything else (a pattern, a URL, a port) is dropped. */
export function forkPlanModeWebHosts(settings: unknown): string[] {
  const list = (settings as ForkPlanModeWebSettings | null | undefined)?.forkPlanModeWebHosts
  if (!Array.isArray(list)) {
    return []
  }
  return list.flatMap((entry) => {
    const host = typeof entry === 'string' ? entry.trim().toLowerCase().replace(/\.$/, '') : ''
    return HOST.test(host) ? [host] : []
  })
}

/** True when `url` is an http(s) page on a listed host or one of its subdomains, with no user info. */
export function forkPlanModeWebFetchListed(url: unknown, hosts: readonly string[]): boolean {
  if (typeof url !== 'string' || hosts.length === 0) {
    return false
  }
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return false
  }
  if (
    (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') ||
    parsed.username ||
    parsed.password
  ) {
    return false
  }
  const host = parsed.hostname.toLowerCase().replace(/\.$/, '')
  return hosts.some((listed) => host === listed || host.endsWith(`.${listed}`))
}

/** The owner's local MCP servers by configured name; a non-string or blank entry is dropped. */
export function forkPlanModeLocalMcpServers(settings: unknown): string[] {
  const list = (settings as ForkPlanModeWebSettings | null | undefined)?.forkPlanModeLocalMcpServers
  if (!Array.isArray(list)) {
    return []
  }
  return list.flatMap((entry) => (typeof entry === 'string' && entry.trim() ? [entry.trim()] : []))
}
