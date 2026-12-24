// BAD-1868 (FORK.md "Who can approve a bot's tool requests in chat apps"): upstream v1.4.311 lets
// every person on a bot's Who can ask list approve its tool prompts from Telegram and Feishu or
// Lark. The fork keeps that to the owner unless the owner chooses everyone who can ask.

export const FORK_BOT_APPROVERS = ['owner', 'askers'] as const
export type ForkBotApprovers = (typeof FORK_BOT_APPROVERS)[number]

/** Who may approve the bot's tool prompts from a chat app; absent is the owner alone. */
export function forkBotApprovers(bot: { forkApprovers?: ForkBotApprovers }): ForkBotApprovers {
  return bot.forkApprovers ?? 'owner'
}

/** Null when this sender may approve; else the short reason the chat app shows them. Questions and
 *  Stop are not approvals: whoever may ask still answers and stops. BAD-1921: an MCP server's form
 *  (personOnly) is the owner's alone, whoever the bot lets approve. */
export function forkApprovalRefusal(
  bot: { name: string; forkApprovers?: ForkBotApprovers },
  role: 'owner' | 'member' | null,
  isApproval: boolean,
  personOnly = false
): string | null {
  if (personOnly && role !== 'owner') {
    return `Only the owner answers this form for ${bot.name}. It stays open for them.`
  }
  if (!isApproval || role === 'owner' || forkBotApprovers(bot) === 'askers') {
    return null
  }
  return `Only the owner approves ${bot.name}'s tool requests. It stays open for them.`
}

/** forkApprovalRefusal for a prompt a chat app is about to answer. */
export function forkPromptRefusal(
  bot: { name: string; forkApprovers?: ForkBotApprovers },
  role: 'owner' | 'member' | null,
  prompt: { kind: string; personOnly?: boolean }
): string | null {
  return forkApprovalRefusal(bot, role, prompt.kind === 'approval', prompt.personOnly === true)
}
