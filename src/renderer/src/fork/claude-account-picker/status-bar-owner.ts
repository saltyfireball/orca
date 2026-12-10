// BAD-1704 (FORK.md): the status bar's usage and account pickers are this computer's, whatever
// workspace has focus; each paired server is listed in the Claude menu's Servers section.
import type { AccountOwner } from '@/runtime/provider-accounts/ownership/wsl-host-account-owner'

const THIS_COMPUTER: AccountOwner = { target: { kind: 'local' }, wslHostDistro: null }

/** A focused WSL host stays: its distro's accounts are this computer's (WSL-via-orcad D10). */
export function forkStatusBarAccountOwner(focused: AccountOwner | null): AccountOwner {
  return focused?.wslHostDistro ? focused : THIS_COMPUTER
}
