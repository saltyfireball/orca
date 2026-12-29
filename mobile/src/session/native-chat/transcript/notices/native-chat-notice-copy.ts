import type { Translate } from '../../../../i18n/mobile-i18n'
import type { AgentSessionCompactionTokens } from '../../../../../../src/shared/agent-session/conversation-context/agent-session-compaction'
import { nativeChatCompactionSizes } from '../../../../../../src/shared/native-chat/native-chat-context-usage-summary'

export function nativeChatNoticeCopy(t: Translate) {
  return {
    compaction: t('chat.notice.compaction', 'Context compacted'),
    contextCleared: t('chat.notice.contextCleared', 'Context cleared'),
    forkedFrom: t('chat.notice.forkedFrom', 'Forked from'),
    forkedFromSchedules: t(
      'chat.notice.forkedFromSchedules',
      'Scheduled tasks stayed with the original chat.'
    ),
    plan: t('chat.notice.plan', 'Plan'),
    botCreated: t('chat.notice.botCreated', 'Bot created')
  }
}

/** "Context compacted", and the sizes the provider reported when it reported any. */
export function nativeChatCompactionWords(
  tokens: AgentSessionCompactionTokens,
  t: Translate
): { label: string; sizes?: string } {
  const label = tokens.idle
    ? t('chat.notice.idleCompaction', 'Context compacted while idle')
    : t('chat.notice.compaction', 'Context compacted')
  const sizes = nativeChatCompactionSizes(tokens)
  if (!sizes) {
    return { label }
  }
  const { values } = sizes
  const text =
    sizes.copy === 'tokens'
      ? t('chat.notice.compactionTokens', '{{before}} → {{after}} tokens', values)
      : sizes.copy === 'tokensBefore'
        ? t('chat.notice.compactionTokensBefore', 'from {{before}} tokens', values)
        : t('chat.notice.compactionTokensAfter', 'now {{after}} tokens', values)
  return { label, sizes: text }
}

export function nativeChatHostStatusCopy(t: Translate) {
  return {
    'history-repaired': t(
      'chat.hostStatus.historyRepaired',
      "Part of this chat's history couldn't be loaded."
    ),
    'history-item-too-large': t(
      'chat.hostStatus.historyItemTooLarge',
      'This part of the chat was too large to show.'
    ),
    'continued-outside': t('chat.hostStatus.continuedOutside', 'Continued outside this chat.'),
    'continued-outside-rewound': t(
      'chat.hostStatus.continuedOutsideRewound',
      "Continued outside this chat. Earlier replies above are no longer in this conversation's history."
    ),
    'continued-in-new-home': t(
      'chat.hostStatus.continuedInNewHome',
      'Continued in a new Home Chat.'
    ),
    'antigravity-outdated': t(
      'chat.hostStatus.antigravityOutdated',
      'Your Antigravity CLI is older than 1.5.26. Until you update, it saves the MCP server headers and tokens Orca sends it into its saved conversations and forks. Releases before 1.5.24 can also read and write protected files such as .env and .git without asking, and skip your Ask rules and force_ask hooks; releases before 1.5.15 can stop a background subagent when this chat goes idle. Run "agy update", then start a new chat.'
    ),
    'copilot-outdated': t(
      'chat.hostStatus.copilotOutdated',
      'Your GitHub Copilot CLI is older than 1.0.121. Until you update, it runs commands that create, change or delete Git branches and tags without asking, can take a request for changes in plan mode as approval to make them, and counts saved MCP tool approvals as approval for sampling. Run "copilot update", then start a new chat.'
    ),
    'codex-goal-old-mode': t(
      'chat.hostStatus.codexGoalOldMode',
      'Codex refused the new permission mode for this goal, and refused to pause the goal. The goal still runs in the old mode. Press Stop to end it. The new mode applies from your next message.'
    ),
    'goal-held': t(
      'chat.hostStatus.goalHeld',
      'Pause all is on, so Orca paused this goal. A reply that is running finishes, and no further one starts. The goal goes on when Pause all is released.'
    ),
    'goal-not-held': t(
      'chat.hostStatus.goalNotHeld',
      'Pause all is on, but the agent did not pause this goal, so it goes on. Press Stop to end it.'
    ),
    'goal-not-resumed': t(
      'chat.hostStatus.goalNotResumed',
      'Pause all was released, but this goal could not be resumed. Resume it yourself to go on.'
    ),
    'claude-outdated': t(
      'chat.hostStatus.claudeOutdated',
      'Your Claude Code is older than 2.1.269. Until you update, its Plan mode does not hold back an agent started with Full access: such an agent can still change files. Orca restarts the agent without Full access when you pick Plan here, but not when the agent enters Plan by itself, and not in a terminal. Run "claude update", then start a new chat.'
    ),
    'dsh-sandbox-kept': t(
      'chat.hostStatus.dshSandboxKept',
      'This chat was saved with the DeepSeek Harness sandbox on, so commands and file changes start in the sandbox. With Full access, Orca automatically approves requests to run outside it. To work without the sandbox, start a new chat.'
    )
  }
}

/** Fork (BAD-1440): the old agy is the chat's host's, so the notice names that host when known. */
export function antigravityOutdatedOnHostText(
  notice: string,
  hostName: string | null,
  t: Translate
): string {
  return hostName === null
    ? notice
    : t('chat.hostStatus.antigravityOutdatedOnHost', 'On {{host}}: {{notice}}', {
        host: hostName,
        notice
      })
}
