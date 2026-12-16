// Blackfish connector host key (BAD-1889, FORK.md "Blackfish Cloud connector"): until this host signs
// in to the Blackfish login service, an operator-issued key lets it reach the Blackfish connector.
// Self-contained so the renderer and the main process share it.
import { unknownField } from './unknown-field'

export type ForkBlackfishConnectorSettings = {
  /** Fork (BAD-1889): this host's key for the Blackfish connector (bfk_...), used while the cloud provider is Blackfish; unset uses the host's sign-in. */
  forkBlackfishConnectorHostKey?: string
}

const HOST_KEY = /^bfk_[A-Za-z0-9_-]{32,128}$/

/** The saved key when it reads as one, else null. */
export function forkBlackfishConnectorHostKey(settings: unknown): string | null {
  const raw = unknownField(settings, 'forkBlackfishConnectorHostKey')
  const key = typeof raw === 'string' ? raw.trim() : ''
  return HOST_KEY.test(key) ? key : null
}
