// BAD-939 (FORK.md): the account forms for Claude token accounts act on the paired server named by
// --environment / --pairing-code, so a server is set up from another computer. Every other account
// form still acts on this machine and refuses those flags, as upstream does.
import { isLocalEnvironmentSelector } from '../hosts/local-environment-selector'
import { isClaudeTokenAccountAdd } from './claude-token-account-handlers'

type Flags = ReadonlyMap<string, string | boolean>

/** The flag that names a paired server, apart from `--environment local` (this machine). */
function namesServer(flags: Flags): boolean {
  if (flags.has('pairing-code')) {
    return true
  }
  return flags.has('environment') && !isLocalEnvironmentSelector(flags.get('environment'))
}

/** `sub` is the word after `account`. */
export function accountFormActsOnServer(sub: string | undefined, flags: Flags): boolean {
  if (!namesServer(flags)) {
    return false
  }
  const agent = flags.get('agent')
  switch (sub) {
    case 'add':
      return isClaudeTokenAccountAdd(flags)
    case 'list':
      return agent === undefined || agent === 'claude'
    case 'select':
    case 'rm':
    case 'remove':
      return agent === 'claude'
    default:
      return false
  }
}
