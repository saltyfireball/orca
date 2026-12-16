// Upstream cloud switch (BAD-896): the main process reads the saved setting on every call, so a
// change reaches each new request with no restart and the stock cloud modules need no store.
import {
  FORK_STABLY_CLOUD_OFF_MESSAGE,
  type ForkCloudProvider,
  type ForkCloudService,
  forkCloudDomain,
  forkCloudProvider,
  forkCloudServiceUrlFor,
  forkStablyCloudEnabled
} from '../../../shared/fork/stably-cloud'

let readSettings: () => unknown = () => undefined

export function installForkStablyCloudSource(getSettings: () => unknown): void {
  readSettings = getSettings
}

/** True when upstream's hosted services may be called now. */
export function currentForkStablyCloudEnabled(): boolean {
  return forkStablyCloudEnabled(readSettings())
}

/** For code that must stop before a request: throws the off message when the switch is off. */
export function assertForkStablyCloudOn(): void {
  if (!currentForkStablyCloudEnabled()) {
    throw new Error(FORK_STABLY_CLOUD_OFF_MESSAGE)
  }
}

/** The global fetch for a call to an upstream service: refuses once the switch is off, even for a client built while it was on. */
export const forkStablyCloudFetch: typeof globalThis.fetch = (input, init) => {
  assertForkStablyCloudOn()
  return globalThis.fetch(input, init)
}

/** `fetchImpl` for a call to an upstream service, refused the same way once the switch is off. */
export function forkStablyCloudGate(fetchImpl: typeof globalThis.fetch): typeof globalThis.fetch {
  return (input, init) => {
    assertForkStablyCloudOn()
    return fetchImpl(input, init)
  }
}

/** Blackfish Cloud (BAD-1886): the provider for every hosted service, read per call. */
export function currentForkCloudProvider(): ForkCloudProvider {
  return forkCloudProvider(readSettings())
}

/** A hosted service's base URL now; null when the provider is none or Blackfish has no domain. */
export function forkCloudServiceUrl(
  service: ForkCloudService,
  provider: ForkCloudProvider = currentForkCloudProvider()
): string | null {
  return forkCloudServiceUrlFor(provider, service, forkCloudDomain(readSettings()))
}
