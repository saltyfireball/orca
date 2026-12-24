// BAD-1862 (FORK.md "Pairing and device approval need a person"): tabs an agent asked the window to
// open, whose pane the window spawns outside the call (paneKey tabId:leafId), kept for a while for the
// spawn to arrive. Keep electron out of this file: orcad loads it.
import type { PaneAgent } from './pane-held-owners'

const AGENT_TAB_MS = 15_000
const agentTabs = new Map<string, PaneAgent & { until: number }>()

export function forkTabOfPane(paneKey: string | null | undefined): string | null {
  const at = paneKey ? paneKey.indexOf(':') : -1
  return at > 0 ? paneKey!.slice(0, at) : null
}

export function forkKeepAgentTab(tabId: string, agent: PaneAgent): void {
  const now = Date.now()
  for (const [tab, { until }] of agentTabs) {
    if (until < now) {
      agentTabs.delete(tab)
    }
  }
  agentTabs.set(tabId, { ...agent, until: now + AGENT_TAB_MS })
}

/** The agent that asked for the tab this pane is in, once. */
export function forkTakeAgentTab(paneKey: string | null): PaneAgent | null {
  const tab = forkTabOfPane(paneKey)
  const kept = tab ? agentTabs.get(tab) : undefined
  if (!tab || !kept) {
    return null
  }
  agentTabs.delete(tab)
  return kept.until >= Date.now() ? { by: kept.by, chat: kept.chat } : null
}
