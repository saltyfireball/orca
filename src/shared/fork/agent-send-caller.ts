// BAD-1390 (FORK.md "An agent's orca agent send is not the person's"): who runs `orca agent send`.
// The CLI names the first agent marker of its own environment (BAD-1374's list), its terminal and
// its own Orca session; the host reads an agent's send as the agent's, not the person's. Pure,
// shared by the CLI and main. An older host drops the fields, and the send reads as the person's.
import * as z from 'zod'
import { readInjectedAgentSessionId } from '../agent-session/lifecycle/launch/agent-session-caller-env'
import { PAIRING_AGENT_MARKER_MAX_LENGTH, pairingAgentMarker } from './pairing-person'

const CALLER_FIELD_MAX_LENGTH = 256

export type ForkAgentSendCallerParams = {
  /** The first agent marker set in the CLI's environment, by name. */
  callerAgentMarker?: string
  /** The terminal the CLI ran in (`ORCA_TERMINAL_HANDLE`), on this host only. */
  callerTerminalHandle?: string
  /** The Orca session the CLI ran in (`ORCA_AGENT_SESSION_ID`), on this host only. */
  callerAgentSessionId?: string
}

/** The `agent.send` params fields; not strict, as the rest of the params. */
export function forkAgentSendCallerFields() {
  return {
    callerAgentMarker: z.string().min(1).max(PAIRING_AGENT_MARKER_MAX_LENGTH).optional(),
    callerTerminalHandle: z.string().min(1).max(CALLER_FIELD_MAX_LENGTH).optional(),
    callerAgentSessionId: z.string().min(1).max(CALLER_FIELD_MAX_LENGTH).optional()
  }
}

/** What the CLI sends; a terminal handle and a session ID name nothing on another host. */
export function forkAgentSendCallerParams(
  env: Readonly<Record<string, string | undefined>>,
  remote: boolean
): ForkAgentSendCallerParams {
  const marker = pairingAgentMarker(env)
  const handle = remote ? undefined : env.ORCA_TERMINAL_HANDLE?.trim()
  const session = remote ? undefined : readInjectedAgentSessionId(env)
  return {
    ...(marker ? { callerAgentMarker: marker } : {}),
    ...(handle ? { callerTerminalHandle: handle.slice(0, CALLER_FIELD_MAX_LENGTH) } : {}),
    ...(session ? { callerAgentSessionId: session.slice(0, CALLER_FIELD_MAX_LENGTH) } : {})
  }
}
