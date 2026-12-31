// BAD-2186 (FORK.md "Computer Use takes the foreground only after a person"): --restore-window and
// launch-app --activate bring an app to the front and use the person's own keyboard and pointer. Only
// the guide told an agent to ask first. The question is asked here, in every permission mode, and an
// Allow covers that app for that chat until Orca restarts.
import type { RpcContext } from '../../runtime/rpc/core'
import { sessionCallerOf } from '../../runtime/orchestration/addressing/orchestration-caller-identity'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { assertTeamAllowsComputerUse } from '../../computer/computer-team-policy'
import { callComputerSidecarListApps } from '../../computer/sidecar-transport/sidecar-client'
import { forkPersonAskReason } from '#shared/fork/pairing-person-ask-text'
import { forkPlaceOfCall } from '../browser-tab-person/browser-call-asker'
import { forkTerminalRunUnattended } from '../browser-tab-person/unattended-terminal-run'
import {
  forkPairingAgentCaller,
  forkRequirePairingPerson,
  PairingCallerGoneError,
  PairingNeedsPersonError,
  type PairingCallerEvidence
} from '../pairing-person/pairing-person-gate'
import { forkChatTurnStartedByPerson } from './chat-turn-starter'

type ForegroundParams = { app: string; restoreWindow?: boolean; activate?: boolean }
type AskedApp = { label: string; key: string | null }

const MAX_ALLOWED = 500
const allowed = new Set<string>()
const asking = new Map<string, Promise<void>>()

export function resetForkComputerForeground(): void {
  allowed.clear()
  asking.clear()
}

/** The app by its running name and stable id. One that is not running has no key: never remembered. */
async function askedApp(app: string): Promise<AskedApp> {
  const wanted = app.trim().toLowerCase()
  const running = await callComputerSidecarListApps().then(
    ({ apps }) => apps,
    () => []
  )
  const found = running.find(
    ({ name, bundleId, pid }) =>
      wanted === `pid:${pid}` || wanted === bundleId?.toLowerCase() || wanted === name.toLowerCase()
  )
  return found
    ? {
        label: forkPersonAskReason(found.name) ?? 'an app',
        key: found.bundleId ?? found.name.toLowerCase()
      }
    : { label: `"${forkPersonAskReason(app) ?? 'an app'}"`, key: null }
}

function refuseUnstarted(who: string): never {
  throw new PairingNeedsPersonError(
    `Refused: no person started this turn (${who}), so it cannot take the user's screen, keyboard and pointer. Nothing was sent. Work in the background without --restore-window or --activate, or tell the user what needs the foreground and let them ask for it.`
  )
}

async function requireStartedTurn(
  ctx: RpcContext,
  sessionId: string | undefined,
  terminalHandle: string | undefined
): Promise<boolean> {
  if (sessionId) {
    const host = getStructuredAgentSessionHost()
    const started = host ? await forkChatTurnStartedByPerson(host, sessionId) : null
    if (started === false) {
      refuseUnstarted("another agent, an automation, a goal or Orca's own continue did")
    }
    return started === true
  }
  // A paired computer's terminal is not one of this computer's.
  if (ctx.caller?.kind === 'paired-device') {
    return false
  }
  const dispatch = terminalHandle
    ? ctx.runtime.parts.orchestration
        .getOrchestrationDb()
        .dispatchLookup.getActiveDispatchForTerminal(terminalHandle)
    : undefined
  if (dispatch) {
    refuseUnstarted('this terminal works on a task another agent gave it')
  }
  const { pty } = await forkPlaceOfCall(ctx, terminalHandle)
  if (pty && forkTerminalRunUnattended(ctx, pty)) {
    refuseUnstarted(
      'this terminal is an automation run that a schedule, an event or an agent started'
    )
  }
  return false
}

/** First call of every computer method that can take the foreground. Background calls return at once. */
export async function forkComputerForegroundPerson(
  ctx: RpcContext,
  params: ForegroundParams
): Promise<void> {
  if (params.restoreWindow !== true && params.activate !== true) {
    return
  }
  assertTeamAllowsComputerUse()
  const sessionId = sessionCallerOf(ctx.orchestrationCaller)?.sessionId
  const terminalHandle = ctx.orchestrationCompatibilityEvidence?.terminalHandle
  const evidence: PairingCallerEvidence = {
    ...(sessionId ? { agentSessionId: sessionId, transportAgent: 'the agent of a chat' } : {}),
    ...(terminalHandle ? { terminalHandle } : {})
  }
  if (!(await forkPairingAgentCaller(ctx, evidence))) {
    return
  }
  const started = await requireStartedTurn(ctx, sessionId, terminalHandle)
  const app = await askedApp(params.app)
  const covers = sessionId && started && app.key ? `${sessionId}\n${app.key}` : null
  const ask = async (): Promise<void> => {
    await forkRequirePairingPerson(
      ctx,
      'computer-foreground',
      evidence,
      covers
        ? 'Allow covers this app for this chat until Orca restarts.'
        : 'Allow covers this one action.',
      { label: app.label }
    )
  }
  if (!covers) {
    return ask()
  }
  // Two actions at once share one question; it ends with the call that asked it (BAD-2191), and one
  // that joined it and still runs then asks its own.
  while (!allowed.has(covers)) {
    const joined = asking.get(covers)
    if (!joined) {
      return askOnce(covers, ask)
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

function askOnce(covers: string, ask: () => Promise<void>): Promise<void> {
  const pending = ask()
    .then(() => {
      allowed.add(covers)
      if (allowed.size > MAX_ALLOWED) {
        allowed.delete([...allowed][0]!)
      }
    })
    .finally(() => asking.delete(covers))
  asking.set(covers, pending)
  return pending
}
