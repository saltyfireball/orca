import type { AgentChatPermissionChoice } from '#shared/agent-launch/permissions/agent-chat-permission-mode'

/** BAD-2177: what Orca wrote to a Codex thread for the turns Codex starts by itself. */
export type ForkCodexLivePermission = {
  /** Counts picks, so a slower older one never lands after a newer one. */
  picks: number
  /** Counts policy writes, a message's too: only the last one's answer counts. */
  writes: number
  picked?: AgentChatPermissionChoice
  /** Codex took it, and it runs from the next turn that opens. */
  next?: { mode: AgentChatPermissionChoice; reported: string | null }
  /** Codex did not take the picked mode. */
  failed?: boolean
  /** The last pick's write; never rejects. */
  pending?: Promise<void>
}
