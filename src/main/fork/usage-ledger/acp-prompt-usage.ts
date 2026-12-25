// BAD-2129 (FORK.md "Spend caps for every agent"): the token totals an ACP agent puts in its answer to
// a prompt, for the usage ledger. GitHub Copilot's count from when its process loaded the session, so
// the totals the ledger saved go on only when Orca reattached to the process it had left running.
import { FORK_USAGE_NO_TOKENS, type ForkUsageTokens } from '../../../shared/fork/usage-ledger'
import type { PromptResponse } from '../../acp/generated/acp-protocol.generated'
import type { AcpLaunchSpec } from '../../acp/launch/acp-launch-contract'
import {
  forkUsageLedgerNewTotals,
  forkUsageLedgerObserveTotals,
  forkUsageLedgerObserveUncounted
} from './usage-ledger-service'

const count = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.round(value) : 0

/** Copilot counts cache reads and writes inside its input, and reasoning inside its output. */
export function acpUsageTotals(usage: PromptResponse['usage']): ForkUsageTokens | null {
  if (!usage) {
    return null
  }
  const input = count(usage.inputTokens)
  const cacheReadTokens = Math.min(count(usage.cachedReadTokens), input)
  const cacheWriteTokens = Math.min(count(usage.cachedWriteTokens), input - cacheReadTokens)
  return {
    ...FORK_USAGE_NO_TOKENS,
    inputTokens: input - cacheReadTokens - cacheWriteTokens,
    cacheReadTokens,
    cacheWriteTokens,
    outputTokens: count(usage.outputTokens)
  }
}

/** Hook (ACP turns): counts each answered prompt of an agent that reports its totals. */
export function forkAcpPromptUsage(
  spec: Pick<AcpLaunchSpec, 'agent' | 'dialect'>,
  child: { sessionId: string; connection: { kept?: unknown } | null }
): { onPromptResult?: (result: PromptResponse) => void } {
  if (!spec.dialect.promptUsageTotals) {
    return {}
  }
  const { sessionId } = child
  if (!child.connection?.kept) {
    forkUsageLedgerNewTotals(sessionId)
  }
  return {
    onPromptResult: ({ usage }) => {
      const total = acpUsageTotals(usage)
      if (total) {
        forkUsageLedgerObserveTotals(sessionId, spec.agent, total)
      } else {
        forkUsageLedgerObserveUncounted(sessionId, spec.agent)
      }
    }
  }
}
