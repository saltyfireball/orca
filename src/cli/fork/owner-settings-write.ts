// BAD-2197 (FORK.md "Owner-only actions need a person"): how an orca command writes an owner-only
// setting. fork.settings.update carries the caller's report, so a person's own terminal writes at
// once and an agent waits for a person; the host counts every orca CLI call of settings.update as an agent.
import type { PairingCallerReport } from '#shared/fork/pairing-person'
import { isRefusedByHost } from '#shared/older-versions/hosts-before'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import type { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'

const OLDER_HOST =
  'The host does not support this setting from the command line yet. Update Orca on that host and try again.'

/** Writes `set` as `orca settings set` does; throws when the host refuses a key. Unset values are left alone. */
export async function forkWriteOwnerSettings(
  client: Pick<RuntimeClient, 'call'>,
  set: Partial<GlobalSettings>,
  report: PairingCallerReport
) {
  const reply = await client
    .call('fork.settings.update', { set, ...report })
    .catch((error: unknown) => {
      if (isRefusedByHost(error)) {
        throw new RuntimeClientError('incompatible_runtime', OLDER_HOST)
      }
      throw error
    })
  const [rejected] = reply.result.rejected
  if (rejected?.reason.startsWith('unknown setting')) {
    throw new RuntimeClientError('incompatible_runtime', OLDER_HOST)
  }
  if (rejected) {
    throw new RuntimeClientError('invalid_argument', `${rejected.key}: ${rejected.reason}`)
  }
  return reply
}
