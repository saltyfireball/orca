import {
  describeKeychainUnavailable,
  probeMacosKeychainReachability
} from './macos-keychain-reachability'
import { withholdSafeStorage } from './safe-storage-availability'
import {
  probeServeKeychainGrant,
  serveKeychainAllowed
} from '../fork/serve-keychain/serve-keychain-team-id'

/** Probe headless macOS keychains in a bounded child before secret access; desktop sessions can answer prompts (#25453). */
export async function withholdUnreachableKeychainForServe(
  deps: {
    platform?: NodeJS.Platform
    /** A mock keychain never prompts, so there is nothing to probe. */
    usesMockKeychain?: boolean
    probe?: typeof probeMacosKeychainReachability
    /** Fork (BAD-949): packaged builds only; a dev run has a desktop to answer. */
    packaged?: boolean
    grant?: typeof probeServeKeychainGrant
    allowed?: boolean
    warn?: (message: string) => void
  } = {}
): Promise<void> {
  if ((deps.platform ?? process.platform) !== 'darwin' || deps.usesMockKeychain === true) {
    return
  }
  // Fork (BAD-949): a build whose keychain grant is per build prompts after every update.
  if ((deps.packaged ?? true) && !(deps.allowed ?? serveKeychainAllowed())) {
    const grant = await (deps.grant ?? probeServeKeychainGrant)()
    if (grant.kind === 'per-build') {
      withholdSafeStorage(grant.reason)
      ;(deps.warn ?? console.warn)(
        `[secrets] Secrets are unavailable for this run: ${grant.reason}. Orca will not use the keychain, so sealed settings such as a saved proxy URL are not applied. Set ORCA_SERVE_KEYCHAIN=allow to use the keychain when someone can answer its prompt.`
      )
      return
    }
  }
  const reachability = await (deps.probe ?? probeMacosKeychainReachability)()
  if (reachability.kind !== 'unavailable') {
    return
  }
  const reason = describeKeychainUnavailable(reachability.reason)
  withholdSafeStorage(reason)
  ;(deps.warn ?? console.warn)(
    `[secrets] Secrets are unavailable for this run: ${reason}. Orca will not use the keychain until it restarts, so sealed settings such as a saved proxy URL are not applied. Start orca serve from a logged-in desktop session, or unlock the login keychain, to seal credentials.`
  )
}
