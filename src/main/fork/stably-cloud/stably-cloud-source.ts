// Upstream cloud switch (BAD-896): the main process reads the saved setting on every call, so a
// change reaches each new request with no restart and the stock cloud modules need no store.
import {
  blackfishCloudServiceUrl,
  FORK_STABLY_CLOUD_OFF_MESSAGE,
  forkCloudProvider,
  forkStablyCloudEnabled,
  type ForkCloudProvider,
  type ForkCloudService
} from '../../../shared/fork/stably-cloud'

let readSettings: () => unknown = () => undefined

export function installForkStablyCloudSource(getSettings: () => unknown): void {
  readSettings = getSettings
}

/** The saved settings as the source reads them, for the other fork cloud readers. */
export function currentForkCloudSettings(): unknown {
  return readSettings()
}

/** Who hosts the cloud services now (Blackfish Cloud; BAD-1889 stand-in for BAD-1887's reader). */
export function currentForkCloudProvider(): ForkCloudProvider {
  return forkCloudProvider(readSettings())
}

/** The Blackfish address of one hosted service, or null while no Blackfish domain is configured. */
export function forkCloudServiceUrl(service: ForkCloudService): string | null {
  return blackfishCloudServiceUrl(readSettings(), service)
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
