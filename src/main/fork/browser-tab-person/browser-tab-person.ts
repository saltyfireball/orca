// BAD-2240 (FORK.md "An agent asks before it uses a tab a person opened"): the browser an agent drives
// is signed in as the person. An agent that uses a tab a person opened, or a tab of another workspace,
// or reads cookies, waits for a yes that counts for that site in that chat. Chats on Full access go on
// unasked, since bots run there with no person.
import {
  FORK_BROWSER_OPENS_TAB,
  forkBrowserCallMayAsk,
  forkBrowserTabAskOn
} from '#shared/fork/browser-tab-ask'
import type { ForkBrowserChatWord } from '#shared/fork/browser-chat-word'
import { forkPersonAskReason } from '#shared/fork/pairing-person-ask-text'
import { remoteCliBrowserScopeWorkspaceId } from '../../runtime/desktop-browser-bridge/remote-cli-browser-scope'
import { isAgentRpcCaller } from '../../runtime/rpc/callers/rpc-caller-identity'
import type { RpcContext, RpcRequest } from '../../runtime/rpc/core'
import { forkAskerLabel } from '../pairing-person/person-ask-names'
import {
  forkRequirePairingPerson,
  PairingCallerGoneError,
  PairingNeedsPersonError
} from '../pairing-person/pairing-person-gate'
import { forkBrowserAskerUnattended } from './browser-asker-unattended'
import { forkBrowserCallAsker, type BrowserCallAsker } from './browser-call-asker'
import { forkBrowserChatWordOf, forkStatedBrowserAsker } from './browser-chat-word'
import {
  forkBrowserCallTarget,
  forkCallReadsCookies,
  forkEveryTab,
  forkIsAgentsTab,
  forkSitesOfCall,
  textField
} from './browser-call-target'
import {
  forkAllowBrowserSite,
  forkBrowserSiteAllowed,
  forkNoteAgentTab
} from './browser-tab-grants'

export type ForkBrowserCall = {
  params: unknown
  done: (result: unknown) => void
  /** This host's word on its own chat, for the desktop an SSH host's command goes on to (BAD-2285). */
  chat?: () => Promise<ForkBrowserChatWord>
}

type Request = Pick<RpcRequest, 'method' | 'orchestrationCompatibilityEvidence' | 'forkBrowserChat'>

const asking = new Map<string, Promise<void>>()

function askIsOn(ctx: RpcContext): boolean {
  try {
    return forkBrowserTabAskOn(ctx.runtime.parts.host.requireStore().getSettings())
  } catch {
    return true
  }
}

/** Hook of the dispatcher, before a browser call is sent anywhere. Null: the call goes on as it is. */
export function forkBrowserTabPerson(
  ctx: RpcContext,
  request: Request,
  params: unknown
): Promise<ForkBrowserCall> | null {
  const mayAsk = forkBrowserCallMayAsk(request.method)
  if (
    (!mayAsk && !FORK_BROWSER_OPENS_TAB.has(request.method)) ||
    !isAgentRpcCaller(ctx.caller) ||
    // A teammate's or phone's call keeps its own limits.
    (ctx.caller?.kind !== 'local-cli' &&
      ctx.forkSameComputerPort === undefined &&
      !(request.forkBrowserChat !== undefined && ctx.callerScope?.kind === 'runtime-paired'))
  ) {
    return null
  }
  return mayAsk ? beforeUse(ctx, request, params) : beforeOpening(ctx, request, params)
}

/** Null for a person, and for another computer's call that says nothing of its chat (an older host). */
async function askerOf(ctx: RpcContext, request: Request): Promise<BrowserCallAsker | null> {
  const bridged = remoteCliBrowserScopeWorkspaceId() !== undefined
  const here = bridged
    ? null
    : await forkBrowserCallAsker(ctx, request.method, request.orchestrationCompatibilityEvidence)
  const elsewhere = bridged || ctx.caller?.kind !== 'local-cli'
  return here ?? (elsewhere ? forkStatedBrowserAsker(ctx, request.forkBrowserChat) : null)
}

async function beforeOpening(
  ctx: RpcContext,
  request: Request,
  params: unknown
): Promise<ForkBrowserCall> {
  const asker = await askerOf(ctx, request)
  // Only a page that was not there before is the agent's.
  const before = asker
    ? new Set((await forkEveryTab(ctx.runtime)).map(({ browserPageId }) => browserPageId))
    : null
  return {
    params,
    ...(asker ? { chat: () => forkBrowserChatWordOf(asker) } : {}),
    done: (result) => {
      const page = textField(result, 'browserPageId')
      if (asker && page && !before?.has(page)) {
        forkNoteAgentTab(page, asker.owner)
      }
    }
  }
}

/** Tabs the page opened because of the agent's action are the agent's too. */
function noteNewTabs(result: unknown, asker: BrowserCallAsker): void {
  const effects: unknown =
    typeof result === 'object' && result !== null ? Reflect.get(result, 'effects') : undefined
  const opened: unknown =
    typeof effects === 'object' && effects !== null ? Reflect.get(effects, 'newTabs') : undefined
  for (const tab of Array.isArray(opened) ? opened : []) {
    const page = textField(tab, 'browserPageId')
    if (page) {
      forkNoteAgentTab(page, asker.owner)
    }
  }
}

async function beforeUse(
  ctx: RpcContext,
  request: Request,
  params: unknown
): Promise<ForkBrowserCall> {
  const asker = await askerOf(ctx, request)
  if (!asker) {
    return { params, done: () => {} }
  }
  const { method } = request
  const go = {
    done: (result: unknown): void => noteNewTabs(result, asker),
    chat: () => forkBrowserChatWordOf(asker)
  }
  if (asker.fullAccess || !askIsOn(ctx)) {
    return { params, ...go }
  }
  const cookies = forkCallReadsCookies(method, params)
  let answered = params
  let onceAllowed: readonly string[] = []
  // The page can go to another site while the question waits, so it is looked at again after a yes.
  for (;;) {
    const target = await forkBrowserCallTarget(ctx.runtime, answered)
    if (!target || (!cookies && forkIsAgentsTab(target, asker))) {
      return { params: answered, ...go }
    }
    const sites = forkSitesOfCall(method, answered, target).filter(
      (site) =>
        !onceAllowed.includes(site) && !(asker.owner && forkBrowserSiteAllowed(asker.owner, site))
    )
    if (sites.length === 0) {
      return { params: answered, ...go }
    }
    await requireYes(asker, sites, cookies, target.tab.title)
    if (!asker.owner) {
      onceAllowed = [...onceAllowed, ...sites]
    }
    // The person said yes to this page, not to the one that is active by now.
    answered = { ...Object(answered), page: target.tab.browserPageId }
  }
}

async function requireYes(
  asker: BrowserCallAsker,
  sites: readonly string[],
  cookies: boolean,
  title: string
): Promise<void> {
  const { owner } = asker
  if (!owner) {
    return ask(asker, sites, title)
  }
  // Two calls at once share one question; it ends with the call that asked it, and one that joined it
  // and still runs then asks its own (BAD-2191).
  const key = `${owner}\n${sites.join('\n')}`
  while (!sites.every((site) => forkBrowserSiteAllowed(owner, site))) {
    const joined = asking.get(key)
    if (!joined) {
      const pending = askForOwner(asker, owner, sites, cookies, title).finally(() =>
        asking.delete(key)
      )
      asking.set(key, pending)
      return pending
    }
    try {
      await joined
    } catch (error) {
      if (!(error instanceof PairingCallerGoneError)) {
        throw error
      }
    }
  }
}

async function askForOwner(
  asker: BrowserCallAsker,
  owner: string,
  sites: readonly string[],
  cookies: boolean,
  title: string
): Promise<void> {
  await refuseUnattended(asker, sites, cookies)
  await ask(asker, sites, title)
  const who = (await forkAskerLabel(asker.ctx, asker.evidence)) ?? 'an agent'
  for (const site of sites) {
    forkAllowBrowserSite(owner, site, who)
  }
}

async function refuseUnattended(
  asker: BrowserCallAsker,
  sites: readonly string[],
  cookies: boolean
): Promise<void> {
  if (!(await forkBrowserAskerUnattended(asker))) {
    return
  }
  const site = sites.join(' and ')
  throw new PairingNeedsPersonError(
    `Refused: no person started this turn, so nobody can be asked about ${site}. ${
      cookies
        ? 'Cookies can sign anyone in as the user. Work in the page itself instead of reading them'
        : 'The tab was not opened by you. Open your own with `orca tab create --url <url>` and use that one'
    }, or tell the user which site you need and why: a yes they give in this chat also counts for later turns. A chat on Full access is not asked. Nothing was done.`
  )
}

async function ask(
  asker: BrowserCallAsker,
  sites: readonly string[],
  title: string
): Promise<void> {
  const tab = forkPersonAskReason(title)
  await forkRequirePairingPerson(
    asker.ctx,
    'browser-tab',
    asker.evidence,
    `${tab ? `Tab: "${tab}". ` : ''}${
      asker.owner
        ? 'Allow counts for this site in this chat or agent session until Orca restarts; Settings > Blackfish takes it back.'
        : 'Allow covers this one action.'
    }`,
    { label: sites.join(' and ') }
  )
}
