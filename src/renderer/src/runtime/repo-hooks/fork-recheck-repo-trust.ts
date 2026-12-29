// BAD-2173 (FORK.md "Always trust belongs to one repository"): a trusted project's setup is not asked
// about, so this window would not learn that another repository now sits at the project's path. A
// check of its hooks has the host settle that, and the trust is then read again.
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { canUseRepoWideTrust } from '#shared/workspace-setup/hooks/orca-hook-trust-entries'
import type { PersistedTrustedOrcaHooks } from '#shared/workspace-setup/orca-yaml-hook-types'
import { readPairedTrustOrSkip, type HookTrustApproval } from './hook-script-confirmation'
import { isPairedRuntimeHostId, type PairedHookTrustPairing } from './remote-orca-hook-trust'
import { checkRuntimeHooks } from './runtime-hooks-client'
import { sanitizeTrustedOrcaHooks } from '@/store/slices/ui/ui-slice-hydration-sanitizers'

type EndedTrust =
  | { skip: HookTrustApproval }
  | { skip?: undefined; trust: PersistedTrustedOrcaHooks; pairing?: PairedHookTrustPairing }

/** Null while the project is still trusted, or when the host cannot say; it checks again on its own. */
export async function forkRecheckRepoTrust(
  hostId: ExecutionHostId,
  repoId: string,
  repos: readonly { id: string }[],
  signal: AbortSignal | undefined,
  isCancelled: () => boolean
): Promise<EndedTrust | null> {
  try {
    await checkRuntimeHooks(hostId, repoId, { signal })
    if (!isPairedRuntimeHostId(hostId)) {
      const trust = sanitizeTrustedOrcaHooks((await window.api.ui.get()).trustedOrcaHooks)
      return canUseRepoWideTrust(trust, repos, repoId) ? null : { trust }
    }
  } catch {
    return null
  }
  const paired = await readPairedTrustOrSkip(hostId, signal, isCancelled)
  if (paired.skip) {
    return { skip: paired.skip }
  }
  const trust = paired.trust ?? {}
  return canUseRepoWideTrust(trust, repos, repoId) ? null : { trust, pairing: paired.pairing }
}
