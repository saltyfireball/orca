// Fork hooks for bot-structured-session-wiring.ts. That upstream file sits at max-lines, so its
// session-instructions import comes through here with the fork's two hooks, and the custom ACP
// persona check wraps upstream's own instructions resolver (BAD-1640; resolver since v1.4.317).
import { createBotSessionInstructionsResolver as upstreamResolver } from '../bots/bot-session-instructions'
import { forkCustomAcpBotInstructions } from './custom-acp-agents/custom-acp-bot-session'

export { botTurnChatApps } from '../bots/bot-session-instructions'
export { forkNoteBackgroundRuns } from './background-runs/background-run-status'

type Resolve = ReturnType<typeof upstreamResolver>
type ForkRecord = Parameters<Resolve>[1] & Parameters<typeof forkCustomAcpBotInstructions>[1]
type Tail<T extends unknown[]> = T extends [unknown, unknown, ...infer R] ? R : never

/** FORK.md "Custom ACP agents": upstream's resolver, except that an agent that keeps its own
 *  persona gets the rules only (plus upstream's bound-project block, which is not persona). */

export function createBotSessionInstructionsResolver(
  ...resolverArgs: Parameters<typeof upstreamResolver>
): (
  ...args: [Parameters<Resolve>[0], ForkRecord, ...Tail<Parameters<Resolve>>]
) => ReturnType<Resolve> {
  const upstream = upstreamResolver(...resolverArgs)
  return (bot, record, ...rest) =>
    forkCustomAcpBotInstructions(bot, record) ?? upstream(bot, record, ...rest)
}
