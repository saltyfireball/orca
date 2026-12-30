// BAD-2240: which sites a chat or terminal may use in a person's tabs, and which tabs an agent opened.
// In memory: after a restart Orca asks again, also for a tab an agent opened before it.
import { randomUUID } from 'node:crypto'
import type { ForkBrowserTabGrant } from '#shared/fork/browser-tab-ask'

const MAX_GRANTS = 500
const MAX_TABS = 2_000

type Grant = ForkBrowserTabGrant & { owner: string }

const grants = new Map<string, Grant>()
const openers = new Map<string, string | null>()

function keep<T>(map: Map<string, T>, key: string, value: T, max: number): void {
  map.delete(key)
  map.set(key, value)
  if (map.size > max) {
    map.delete(map.keys().next().value!)
  }
}

const keyOf = (owner: string, site: string): string => `${owner}\n${site}`

export function forkBrowserSiteAllowed(owner: string, site: string): boolean {
  return grants.has(keyOf(owner, site))
}

export function forkAllowBrowserSite(owner: string, site: string, who: string): void {
  const grant = { id: randomUUID(), owner, site, who, allowedAt: Date.now() }
  keep(grants, keyOf(owner, site), grant, MAX_GRANTS)
}

export function forkBrowserTabGrants(): ForkBrowserTabGrant[] {
  return [...grants.values()].map(({ owner: _owner, ...grant }) => grant).toReversed()
}

export function forkForgetBrowserTabGrant(id: string): { removed: boolean } {
  for (const [key, grant] of grants) {
    if (grant.id === id) {
      return { removed: grants.delete(key) }
    }
  }
  return { removed: false }
}

/** `owner` null: an agent Orca can name no chat or terminal for. */
export function forkNoteAgentTab(pageId: string, owner: string | null): void {
  keep(openers, pageId, owner, MAX_TABS)
}

/** Who opened the tab: an agent, or undefined when no agent of this run did. */
export function forkAgentTabOpener(pageId: string): string | null | undefined {
  return openers.get(pageId)
}

export function resetForkBrowserTabs(): void {
  grants.clear()
  openers.clear()
}
