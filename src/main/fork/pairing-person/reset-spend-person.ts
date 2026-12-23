// BAD-1577 (FORK.md "Owner-only actions"): spending a Claude usage reset or a Codex reset credit uses
// up an allowance that does not come back. No orca command spends one (the app's button calls it over
// IPC, a paired window and a phone over their pairing), so the orca CLI's transport calling either
// method is an agent speaking the RPC by hand: it waits for a person, as an owner-only setting does.
import { forkHoldByHandMethods, type ByHandHold } from './rpc-by-hand-person'

// One of accounts.ts's own imports, through this one line (v1.4.305 merge: that file is at max-lines).
export { rpcCallerOperationKey } from '../../runtime/rpc/callers/rpc-caller-identity'

/** The accounts methods that spend a reset, and what the question in the app names. */
export const FORK_RESET_SPEND_METHODS: Readonly<Record<string, string>> = {
  'accounts.useClaudeResetGrant': 'Claude usage reset.',
  'accounts.consumeCodexResetCredit': 'Codex reset credit.'
}

const HOLDS: Readonly<Record<string, ByHandHold>> = {
  ...Object.fromEntries(
    Object.entries(FORK_RESET_SPEND_METHODS).map(([name, detail]) => [
      name,
      { action: 'spend-usage-reset', detail: () => detail } as const
    ])
  ),
  // BAD-2081: a person's answer to the offer shown after an account pick; no orca command gives it.
  'accounts.continueLimitedAgents': {
    action: 'continue-limited-agents',
    detail: () => 'Agents stopped at a usage limit.'
  }
}

/** Hook in accounts.ts: the methods that spend a reset or continue the agents a limit stopped ask a
 *  person first when the orca CLI calls. */
export function forkHoldResetSpends<M extends readonly object[]>(methods: M): M[number][] {
  return forkHoldByHandMethods(methods, 'accounts', HOLDS)
}
