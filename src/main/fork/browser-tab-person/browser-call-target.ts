// BAD-2240: the page a browser call would use, whether a person opened it, and the sites it reaches.
import type { BrowserTabInfo } from '#shared/browser/runtime/runtime-browser-contracts'
import { splitAgentBrowserCommandLine } from '../../browser/agent-browser/protocol/agent-browser-passthrough-arguments'
import { runOutsideRemoteCliBrowserScope } from '../../runtime/desktop-browser-bridge/remote-cli-browser-scope'
import type { RpcContext } from '../../runtime/rpc/core'
import { forkAgentTabOpener } from './browser-tab-grants'

type Runtime = RpcContext['runtime']
export type BrowserCallTarget = { tab: BrowserTabInfo; tabs: readonly BrowserTabInfo[] }

const MAX_POPUP_CHAIN = 20

export function textField(value: unknown, name: string): string | undefined {
  const found: unknown =
    typeof value === 'object' && value !== null ? Reflect.get(value, name) : undefined
  return typeof found === 'string' && found ? found : undefined
}

/** Every tab of this computer, whatever an SSH host's command may reach. */
export async function forkEveryTab(runtime: Runtime): Promise<readonly BrowserTabInfo[]> {
  return (await runOutsideRemoteCliBrowserScope(() => runtime.browserTabList({}))).tabs
}

/** Null when the call names no page of this host; its own handler then says so. */
export async function forkBrowserCallTarget(
  runtime: Runtime,
  params: unknown
): Promise<BrowserCallTarget | null> {
  const worktree = textField(params, 'worktree')
  const named = textField(params, 'page')
  if (!named) {
    const { tabs } = await runtime.browserTabList(worktree ? { worktree } : {})
    const index: unknown =
      typeof params === 'object' && params !== null ? Reflect.get(params, 'index') : undefined
    const tab = typeof index === 'number' ? tabs[index] : tabs.find(({ active }) => active)
    return tab ? { tab, tabs } : null
  }
  const page = await runtime.parts.browser.browserRpcRouting.resolvePageReference(named, worktree)
  const tabs = await forkEveryTab(runtime)
  const listed = tabs.find(
    ({ browserPageId, unifiedTabId }) => browserPageId === page || unifiedTabId === page
  )
  if (listed) {
    return { tab: listed, tabs }
  }
  // A teammate's page is in no list of the host's, but its id reaches it.
  try {
    return { tab: (await runtime.browserTabShow({ page })).tab, tabs }
  } catch {
    return null
  }
}

/** Free without a question: a tab this caller opened, or any agent in the caller's own workspace; a
 *  popup is as free as the tab that opened it. */
export function forkIsAgentsTab(
  { tab, tabs }: BrowserCallTarget,
  caller: { owner: string | null; workspaceId?: string }
): boolean {
  let at: BrowserTabInfo | undefined = tab
  for (let hop = 0; at && hop < MAX_POPUP_CHAIN; hop += 1) {
    const opener = forkAgentTabOpener(at.browserPageId)
    if (opener !== undefined) {
      return (
        (opener !== null && opener === caller.owner) ||
        (caller.workspaceId !== undefined && tab.worktreeId === caller.workspaceId)
      )
    }
    const from: string | undefined = at.openerBrowserPageId
    at = from ? tabs.find(({ browserPageId }) => browserPageId === from) : undefined
  }
  return false
}

/** The site as the question names it; null for a page with none, such as a new tab. */
export function forkBrowserSite(url: string | undefined): string | null {
  if (!url || !URL.canParse(url)) {
    return null
  }
  const { protocol, host } = new URL(url)
  if (host) {
    return host
  }
  return protocol === 'about:' ? null : protocol === 'file:' ? 'files on this computer' : protocol
}

function readsCookies(args: readonly string[]): boolean {
  if (args[0] === 'batch') {
    return args.slice(1).some((step) => readsCookies(splitAgentBrowserCommandLine(step)))
  }
  return args[0] === 'cookies' && args[1] !== 'set'
}

export function forkCallReadsCookies(method: string, params: unknown): boolean {
  if (method !== 'browser.exec') {
    return method === 'browser.cookie.get'
  }
  try {
    return readsCookies(splitAgentBrowserCommandLine(textField(params, 'command') ?? ''))
  } catch {
    // A line that does not parse is refused by its handler.
    return false
  }
}

/** The sites a call reaches: the page's own, and the address it goes to or reads cookies of. */
export function forkSitesOfCall(method: string, params: unknown, { tab }: BrowserCallTarget) {
  const named =
    method === 'browser.goto' || method === 'browser.cookie.get'
      ? forkBrowserSite(textField(params, 'url'))
      : null
  return [...new Set([forkBrowserSite(tab.url), named])].filter((site) => site !== null)
}
