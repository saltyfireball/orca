// BAD-2240: which chat or terminal of this computer a browser call is from, and whether it works on
// Full access, read from Orca's own records.
import { chatAsksNoApprovals } from '#shared/agent-launch/permissions/agent-chat-permission-support'
import { withoutFullAccessArgs } from '#shared/agent-launch/permissions/agent-full-access-args'
import { YOLO_TUI_AGENT_ENV } from '#shared/agent-launch/permissions/tui-agent-permissions'
import { resolveStartupShell } from '#shared/agent-launch/startup/tui-agent-startup-shell'
import { isOrcaSessionId } from '#shared/agent-session/identity/orca-session-address'
import type { OrchestrationCompatibilityEvidence } from '#shared/orchestration/orchestration-compatibility-evidence'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { canonicalOrcaSessionId } from '../../runtime/orchestration/addressing/session-lineage/canonical-orca-session-id'
import type { RpcContext } from '../../runtime/rpc/core'
import { chatPermissionNow } from '../../runtime/rpc/methods/orchestration/worker/start/worker-chat-permission'
import { forkCallerProcessTreeReadable } from '../pairing-person/caller-process-tree'
import {
  forkPairingAgentCaller,
  type PairingCallerEvidence
} from '../pairing-person/pairing-person-gate'
import { walkUp } from '../session-caller/caller-walk'
import { forkAskingChat } from '../session-caller/session-caller-process'
import { forkAsLocalCall } from './same-computer-peer'

type Pty = NonNullable<ReturnType<RpcContext['runtime']['parts']['records']['ptyRecordOf']>>

export type BrowserCallAsker = {
  ctx: RpcContext
  /** The chat, terminal or agent program an Allow counts for; null when Orca cannot tell which one calls. */
  owner: string | null
  chat?: string
  terminalHandle?: string
  /** The terminal it runs in, as this computer's records have it. */
  pty?: Pty
  workspaceId?: string
  evidence: PairingCallerEvidence
  fullAccess: boolean
  /** Another host's word on whether a person started the turn (BAD-2285). */
  statedUnattended?: boolean
}

/** The terminal the calling process runs in, or the agent program above it when it runs in none; the
 *  handle it names counts only where that is unreadable. */
export async function forkPlaceOfCall(
  ctx: RpcContext,
  handle: string | undefined
): Promise<{ pty?: Pty; program?: string }> {
  const { records, input } = ctx.runtime.parts
  const peer = await ctx.forkSocketPeerPid?.()
  const walk = peer && forkCallerProcessTreeReadable() ? await walkUp(peer, null) : null
  const ptyId = walk ? walk.ptyId : handle && input.handlePtyId(handle)
  const pty = ptyId ? records.ptyRecordOf(ptyId) : undefined
  return {
    ...(pty ? { pty } : {}),
    ...(walk?.agent && !ptyId ? { program: walk.agent } : {})
  }
}

function startedOnFullAccess({ launchAgent: agent, launchConfig: config }: Pty): boolean {
  if (!agent || !config) {
    return false
  }
  const env = Object.entries(YOLO_TUI_AGENT_ENV[agent] ?? {})
  return (
    withoutFullAccessArgs(agent, config.agentArgs, resolveStartupShell(process.platform)) !==
      config.agentArgs ||
    (env.length > 0 && env.every(([name, value]) => config.agentEnv[name] === value))
  )
}

/** Null for a person, and for a call from another computer, whose chat's mode this one cannot see. */
export async function forkBrowserCallAsker(
  given: RpcContext,
  method: string,
  named: OrchestrationCompatibilityEvidence | undefined
): Promise<BrowserCallAsker | null> {
  const ctx = given.caller?.kind === 'local-cli' ? given : await forkAsLocalCall(given)
  if (!ctx) {
    return null
  }
  const chat = await forkAskingChat(ctx, named?.agentSessionId, method)
  if (chat) {
    const record = getStructuredAgentSessionHost()?.deps.store.getRecord(chat)
    return {
      ctx,
      owner: `chat ${isOrcaSessionId(chat) ? canonicalOrcaSessionId(chat) : chat}`,
      chat,
      ...(record ? { workspaceId: record.location.workspaceId } : {}),
      evidence: { agentSessionId: chat, transportAgent: 'the agent of a chat' },
      fullAccess:
        chatPermissionNow(chat)?.mode === 'full-access' ||
        (record !== undefined && record !== null && chatAsksNoApprovals(record.provider))
    }
  }
  const handle = named?.terminalHandle
  const evidence = handle ? { terminalHandle: handle } : {}
  if (!(await forkPairingAgentCaller(ctx, evidence))) {
    return null
  }
  const { pty, program } = await forkPlaceOfCall(ctx, handle)
  return {
    ctx,
    owner: pty ? `terminal ${pty.ptyId}` : program ? `program ${program}` : null,
    ...(handle ? { terminalHandle: handle } : {}),
    ...(pty ? { pty, workspaceId: pty.worktreeId } : {}),
    evidence,
    fullAccess: pty !== undefined && startedOnFullAccess(pty)
  }
}
