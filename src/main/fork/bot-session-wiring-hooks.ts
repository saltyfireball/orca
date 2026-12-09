// Fork hooks for bot-structured-session-wiring.ts. That upstream file sits at max-lines, so its
// session-instructions import comes through here with the fork's two hooks, and the custom ACP
// persona check rides upstream's own instructions call (BAD-1640).
import type { Bot } from '../../shared/bot-types'
import type { AgentSessionAccountHome } from '../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { botSessionInstructions } from '../bots/bot-session-instructions'
import { forkCustomAcpBotInstructions } from './custom-acp-agents/custom-acp-bot-session'

export { forkNoteBackgroundRuns } from './background-runs/background-run-status'

type Args = Parameters<typeof botSessionInstructions>

/** FORK.md "Custom ACP agents": an agent that keeps its own persona gets the rules only (plus
 *  upstream's bound-project block, which is not persona); any other chat, upstream's instructions. */
export async function forkBotSessionInstructions(
  context: Args[0],
  bots: readonly Bot[],
  record: Args[2] & { provider: string; accountHome: AgentSessionAccountHome },
  launchDirectory: string,
  linkedSkills: string | null
): Promise<string | null> {
  const owned = forkCustomAcpBotInstructions(bots[0] ?? null, record)
  return owned
    ? await owned
    : await botSessionInstructions(context, bots, record, launchDirectory, linkedSkills)
}
