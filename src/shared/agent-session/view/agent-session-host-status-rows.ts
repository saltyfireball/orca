// Keep English text for legacy clients and presentation keys for translated host status rows.

import type { AgentJournalPlainStatusItem } from '../journal/agent-session-journal-types'

export const AGENT_SESSION_HOST_STATUS_COPY = {
  /** A repair skipped rows it could not read. */
  'history-repaired': "Part of this chat's history couldn't be loaded.",
  /** In place of an item too large for any history page. */
  'history-item-too-large': 'This part of the chat was too large to show.',
  /** Before turns the agent's own history has that were made outside this chat. */
  'continued-outside': 'Continued outside this chat.',
  /** The same, when replies above were dropped from the agent's history elsewhere. */
  'continued-outside-rewound':
    "Continued outside this chat. Earlier replies above are no longer in this conversation's history.",
  /** A Home Chat whose own turn started a new one, so its last reply was cut as asked. */
  'continued-in-new-home': 'Continued in a new Home Chat.',
  /** An `agy` before 1.5.26 saves the MCP headers and tokens Orca sends; before 1.5.24 it skips protected paths. */
  'antigravity-outdated':
    'Your Antigravity CLI is older than 1.5.26. Until you update, it saves the MCP server headers and tokens Orca sends it into its saved conversations and forks. Releases before 1.5.24 can also read and write protected files such as .env and .git without asking, and skip your Ask rules and force_ask hooks; releases before 1.5.15 can stop a background subagent when this chat goes idle. Run "agy update", then start a new chat.',
  /** Fork (BAD-1481): a `copilot` before 1.0.121 took Git branch and tag commands as read-only, a
   *  plan-mode request for changes as approval, and saved MCP tool approvals as sampling approvals. */
  'copilot-outdated':
    'Your GitHub Copilot CLI is older than 1.0.121. Until you update, it runs commands that create, change or delete Git branches and tags without asking, can take a request for changes in plan mode as approval to make them, and counts saved MCP tool approvals as approval for sampling. Run "copilot update", then start a new chat.',
  /** Fork (BAD-2202): Codex took neither a narrower mode nor the pause of the goal. */
  'codex-goal-old-mode':
    'Codex refused the new permission mode for this goal, and refused to pause the goal. The goal still runs in the old mode. Press Stop to end it. The new mode applies from your next message.',
  /** Fork (BAD-2215): Pause all paused a goal the agent runs by itself. */
  'goal-held':
    'Pause all is on, so Orca paused this goal. A reply that is running finishes, and no further one starts. The goal goes on when Pause all is released.',
  /** Fork (BAD-2215): the agent refused that pause. */
  'goal-not-held':
    'Pause all is on, but the agent did not pause this goal, so it goes on. Press Stop to end it.',
  /** Fork (BAD-2215): the goal Pause all paused did not go on at its release. */
  'goal-not-resumed':
    'Pause all was released, but this goal could not be resumed. Resume it yourself to go on.',
  /** Fork (BAD-2214): Plan in a `claude` before 2.1.269 lets a process started with --dangerously-skip-permissions write. */
  'claude-outdated':
    'Your Claude Code is older than 2.1.269. Until you update, its Plan mode does not hold back an agent started with Full access: such an agent can still change files. Orca restarts the agent without Full access when you pick Plan here, but not when the agent enters Plan by itself, and not in a terminal. Run "claude update", then start a new chat.',
  /** A DSH session saved with stricter settings than the chat's Full access. */
  'dsh-sandbox-kept':
    'This chat was saved with the DeepSeek Harness sandbox on, so commands and file changes start in the sandbox. With Full access, Orca automatically approves requests to run outside it. To work without the sandbox, start a new chat.'
} as const

export type AgentSessionHostStatusPresentation = keyof typeof AGENT_SESSION_HOST_STATUS_COPY

export function agentSessionHostStatusBody(
  presentation: AgentSessionHostStatusPresentation
): AgentJournalPlainStatusItem {
  return { kind: 'status', text: AGENT_SESSION_HOST_STATUS_COPY[presentation], presentation }
}

export function isAgentSessionHostStatusPresentation(
  presentation: string | undefined
): presentation is AgentSessionHostStatusPresentation {
  return presentation !== undefined && Object.hasOwn(AGENT_SESSION_HOST_STATUS_COPY, presentation)
}
