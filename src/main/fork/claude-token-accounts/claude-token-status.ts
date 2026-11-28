// BAD-906: what the last run of each token account's command said. Held in memory only, and never
// the value: a list or Settings read must not run the command.
import type { ClaudeTokenCommandStatus } from '../../../shared/fork/claude-token-accounts'

const statuses = new Map<string, ClaudeTokenCommandStatus>()

export function claudeTokenStatus(accountId: string): ClaudeTokenCommandStatus {
  return statuses.get(accountId) ?? { state: 'unchecked' }
}

export function rememberClaudeTokenStatus(
  accountId: string,
  result: { ok: true } | { ok: false; message: string },
  now = Date.now()
): void {
  statuses.set(
    accountId,
    result.ok
      ? { state: 'ok', checkedAt: now }
      : { state: 'failed', checkedAt: now, message: result.message }
  )
}

export function forgetClaudeTokenStatus(accountId: string): void {
  statuses.delete(accountId)
}
