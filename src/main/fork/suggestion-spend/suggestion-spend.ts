// Suggestion spend (FORK.md "Spend caps for every agent", BAD-2109): a chat a guard paused or that
// is at a cap gets no suggestion, and what a suggestion's own agent run cost counts as the chat's.
// Keep electron out of this file.
import { forkAgentGuardEngine } from '../agent-guards/agent-guards-service'
import { forkUsageLedgerObserveSuggestion } from '../usage-ledger/usage-ledger-service'
import { readSuggestionAnswer, suggestionUsageArgs } from './suggestion-answer'

/** Hook (suggestion gates): false for a chat a guard paused, or at a cap that covers it. */
export function forkSuggestionAllowed(sessionId: string): boolean {
  const engine = forkAgentGuardEngine()
  return !engine || !(engine.isPaused(sessionId) || engine.caps.reached(sessionId))
}

/** Hook (suggestion runner): a predictor that never reports its usage cannot serve a capped chat. */
export function forkSuggestionPredictorAllowed(sessionId: string, agentId: string): boolean {
  return suggestionUsageArgs(agentId) !== null || !forkAgentGuardEngine()?.caps.covers(sessionId)
}

/** Hook (suggestion runner): extra arguments, so the run prints its usage beside its answer. */
export function forkSuggestionRunArgs(agentId: string): { agentArgs?: string } {
  const agentArgs = suggestionUsageArgs(agentId)
  return agentArgs === null ? {} : { agentArgs }
}

/** Hook (suggestion runner): counts what a finished run cost and returns its text, null for none. */
export function forkSuggestionSettled(
  chat: { sessionId: string; provider: string },
  run: { agentId: string; model: string; output: string }
): string | null {
  const answer = readSuggestionAnswer(run.agentId, run.model, run.output)
  for (const { model, tokens } of answer.usage) {
    forkUsageLedgerObserveSuggestion(chat.sessionId, chat.provider, model, tokens)
  }
  return answer.text
}
