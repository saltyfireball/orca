// BAD-1374 (FORK.md "Pairing and device approval need a person"): what a pairing link or a device
// approval asked from an agent waits on. The CLI names the first agent marker its own environment
// carries; the host adds what it knows of the caller's terminal. Pure, shared by the CLI and main.

/** A status capability: the host reads `callerAgentMarker` on pairing.createOffer. */
export const FORK_PAIRING_PERSON_RUNTIME_CAPABILITY = 'fork.pairing.person.v1' as const

/** Variables an agent's own shell carries and a person's plain terminal pane does not: Orca strips
 *  them from the panes it starts (stripInheritedAgentSessionEnv) and sets its own only for agents. */
export const PAIRING_AGENT_ENV_MARKERS = [
  'CLAUDECODE',
  'CLAUDE_CODE_ENTRYPOINT',
  'CODEX_THREAD_ID',
  'CODEX_SESSION_ID',
  'GEMINI_CLI',
  'ORCA_AGENT_SESSION_ID',
  'ORCA_AGENT_SESSION_TOOL_TOKEN',
  'ORCA_BOT_TOOLS_TOKEN',
  'ORCA_MCP_TOKEN'
] as const

export const PAIRING_AGENT_MARKER_MAX_LENGTH = 64

/** The first agent marker set in this environment, by name; undefined in a person's plain shell. */
export function pairingAgentMarker(
  env: Readonly<Record<string, string | undefined>>
): string | undefined {
  return PAIRING_AGENT_ENV_MARKERS.find((name) => (env[name]?.trim() ?? '') !== '')
}

export type PairingPersonAction =
  | 'pair-link'
  | 'pair-desktop-control'
  | 'pair-mobile'
  | 'approve-device'

export const PAIRING_PERSON_ACTION_TEXT: Record<PairingPersonAction, string> = {
  'pair-link': 'a pairing link (access to this computer)',
  'pair-desktop-control': 'a pairing link that also controls this desktop',
  'pair-mobile': 'a phone pairing code',
  'approve-device': 'approval of a waiting device'
}

export const FORK_PAIRING_NEEDS_PERSON_CODE = 'pairing_needs_person'

/** How long an agent's request waits for the person's answer in the app. */
export const PAIRING_PERSON_CONFIRM_WAIT_MS = 120_000
