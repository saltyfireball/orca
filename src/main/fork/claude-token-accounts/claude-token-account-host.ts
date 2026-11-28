// BAD-906: the Claude account service of this process, for the RPC methods that add and check
// token accounts. The desktop and orcad each build one when they start their accounts.
import type { ClaudeAccountService } from '../../claude-accounts/service'

let installed: ClaudeAccountService | undefined

export function installClaudeTokenAccountService(service: ClaudeAccountService | undefined): void {
  installed = service
}

export function claudeTokenAccountService(): ClaudeAccountService {
  if (!installed) {
    throw new Error('This host does not manage Claude accounts.')
  }
  return installed
}
