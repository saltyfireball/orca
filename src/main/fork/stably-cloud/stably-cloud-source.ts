// Hosted cloud switch (BAD-896, BAD-1887): the main process reads the saved settings on every call,
// so a change reaches each new request with no restart and the stock cloud modules need no store.
import {
  forkCloudConfigured,
  forkCloudOffMessage,
  forkCloudProvider,
  forkCloudServiceUrlFor,
  type ForkCloudProvider,
  type ForkCloudService
} from '../../../shared/fork/stably-cloud'
import { getAppEnvironment, hasAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { setForkBrandCloudProviderReader } from '../../../shared/fork/brand/fork-brand'

let readSettings: () => unknown = () => undefined

export function installForkStablyCloudSource(getSettings: () => unknown): void {
  readSettings = getSettings
  // BAD-1950: upstream's cloud keeps its service names ("Orca Cloud") in branded text.
  setForkBrandCloudProviderReader(currentForkCloudProvider)
}

/** The saved settings as the source reads them, for the other fork cloud readers (BAD-1889). */
export function currentForkCloudSettings(): unknown {
  return readSettings()
}

/** The provider of every hosted service now: orca, blackfish or none. */
export function currentForkCloudProvider(): ForkCloudProvider {
  return forkCloudProvider(readSettings())
}

/** True when the provider's hosted services may be called now: orca, or blackfish with a domain. */
export function currentForkStablyCloudEnabled(): boolean {
  return forkCloudConfigured(readSettings())
}

/** Why no hosted service may be called now (provider none, or Blackfish with no domain). */
export function currentForkCloudOffMessage(): string {
  return forkCloudOffMessage(readSettings())
}

// Loopback http overrides are for development only, as for upstream's env overrides. Read only for
// Blackfish (the only provider with overrides); an environment that cannot say counts as packaged.
function unpackaged(): boolean {
  try {
    return hasAppEnvironment() && !getAppEnvironment().isPackaged()
  } catch {
    return false
  }
}

/** One service's base URL for the provider now, or null when none may be called. */
export function currentForkCloudServiceUrl(service: ForkCloudService): string | null {
  const settings = readSettings()
  const allowLoopbackHttp = forkCloudProvider(settings) === 'blackfish' && unpackaged()
  return forkCloudServiceUrlFor(settings, service, { allowLoopbackHttp })
}

/** One service's base URL for the provider now, or null when none may be called (BAD-1889's name). */
export function forkCloudServiceUrl(service: ForkCloudService): string | null {
  return currentForkCloudServiceUrl(service)
}

/** One service's base URL for the provider now; throws the off message when none may be called. */
export function requireForkCloudServiceUrl(service: ForkCloudService): string {
  const url = currentForkCloudServiceUrl(service)
  if (!url) {
    throw new Error(currentForkCloudOffMessage())
  }
  return url
}

/** For code that must stop before a request: throws the off message when the switch is off. */
export function assertForkStablyCloudOn(): void {
  if (!currentForkStablyCloudEnabled()) {
    throw new Error(currentForkCloudOffMessage())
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
