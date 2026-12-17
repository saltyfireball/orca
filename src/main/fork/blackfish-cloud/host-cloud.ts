// A paired server and the computer that drives it on one cloud (BAD-1944, FORK.md "A paired
// server's cloud"). The server says which provider it signs in to and shares on, so a computer on
// another one can say so plainly and offer to switch it, instead of signing itself in. The Orca
// sign-in tab the desktop shows when its browser comes back names the provider (Blackfish, not Orca).
import type { OrcaAccountServerStatus } from '../../../shared/orca-account-server-sign-in'
import { currentForkCloudProvider } from '../stably-cloud/stably-cloud-source'

/** `status` with the provider this host uses now. */
export function forkWithHostCloud(status: OrcaAccountServerStatus): OrcaAccountServerStatus {
  return { ...status, cloudProvider: currentForkCloudProvider() }
}

/** The sign-in tab's words where they name the cloud. */
export type ForkCloudCallbackCopy = {
  signedIn: string
  cancelled: string
  stoppedWaiting: string
  failed: string
  tryAgainWithError: string
}

type Translate = (key: string, fallback: string, values?: Record<string, string>) => string

/** Blackfish's words with the provider blackfish; null keeps upstream's (orca). */
export function forkCloudCallbackCopy(
  translate: Translate,
  error = ''
): ForkCloudCallbackCopy | null {
  if (currentForkCloudProvider() !== 'blackfish') {
    return null
  }
  return {
    signedIn: translate('fork.cloudSignIn.callback.signedIn', 'Signed in to Blackfish'),
    cancelled: translate('fork.cloudSignIn.callback.cancelled', 'Blackfish sign-in was cancelled'),
    stoppedWaiting: translate(
      'fork.cloudSignIn.callback.stoppedWaiting',
      'Blackfish stopped waiting for this sign-in. Return to Blackfish to sign in again.'
    ),
    failed: translate('fork.cloudSignIn.callback.failed', 'Blackfish could not finish signing in'),
    tryAgainWithError: translate(
      'fork.cloudSignIn.callback.tryAgainWithError',
      'Return to Blackfish and try again. ({{error}})',
      { error }
    )
  }
}
