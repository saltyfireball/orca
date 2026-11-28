// BAD-1031 (FORK.md "Worker archive"): `orca orchestration worker-cleanup --bot B --environment S`
// runs on the caller's own Orca, which asks server S. Only the machine that started a worker on S
// knows which bot started it; S itself sees no bot and would match nothing.
import { isLocalEnvironmentSelector } from '../hosts/local-environment-selector'

/** The server a bot's cleanup names, when the caller's own Orca should ask it; else null. */
export function workerCleanupServerFromHere(
  commandPath: readonly string[],
  flags: ReadonlyMap<string, string | boolean>
): string | null {
  const environment = flags.get('environment')
  return commandPath.join(' ') === 'orchestration worker-cleanup' &&
    typeof flags.get('bot') === 'string' &&
    typeof environment === 'string' &&
    !isLocalEnvironmentSelector(environment)
    ? environment
    : null
}
