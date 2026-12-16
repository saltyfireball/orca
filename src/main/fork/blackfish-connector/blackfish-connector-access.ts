// Blackfish Cloud connector (BAD-1889, FORK.md "Blackfish Cloud connector"): which connector this
// host talks to and as whom. Provider Orca: upstream's, unchanged. Provider Blackfish: the connector
// service on the Blackfish domain, as this host's saved host key (until it signs in to the Blackfish
// login service) or its sign-in there. Provider none, or Blackfish with no domain: no connector.
import { createHash } from 'node:crypto'
import { forkBlackfishConnectorHostKey } from '../../../shared/fork/blackfish-connector'
import { SIGNED_OUT } from '../../connector-cloud/connector-cloud-request'
import type { ConnectorCloudOptions } from '../../connector-cloud/connector-cloud-options'
import { resolveConnectorOrigin } from '../../connector-cloud/connector-origin'
import {
  connectorAccount,
  desktopConnectorCredentials
} from '../../connector-cloud/connector-token-mint'
import type { getOrcaCloudAuthConfig } from '../../orca-profiles/cloud-auth/profile-cloud-auth-config'
import {
  currentForkCloudProvider,
  currentForkCloudSettings
} from '../stably-cloud/stably-cloud-source'
import { blackfishConnectorOrigin } from './blackfish-connector-origin'

// A host key does not expire; the transport renews this often all the same, re-reading the setting.
const KEY_TOKEN_LIFETIME_MS = 60 * 60_000

type ConnectorAccess = Pick<ConnectorCloudOptions, 'origin' | 'account' | 'mintFor' | 'signIn'>

let accountOfKey: { key: string; account: string } | null = null

/** A stable account id for the key's host that never carries the key itself. */
function keyAccount(key: string): string {
  if (accountOfKey?.key !== key) {
    const digest = createHash('sha256').update(key).digest('hex').slice(0, 24)
    accountOfKey = { key, account: `blackfish-key:${digest}` }
  }
  return accountOfKey.account
}

function currentKey(): string | null {
  return currentForkCloudProvider() === 'blackfish'
    ? forkBlackfishConnectorHostKey(currentForkCloudSettings())
    : null
}

/** A host key's account and tokens; read on every mint, so a change or removal applies at once. */
function hostKeyAccess(origin: string): ConnectorAccess {
  return {
    origin,
    account: () => {
      const key = currentKey()
      return key ? keyAccount(key) : null
    },
    // Mints only for the key the account was read from: after a change the old client gets none.
    mintFor: (account) => async () => {
      const key = currentKey()
      if (!key || keyAccount(key) !== account) {
        return SIGNED_OUT
      }
      return {
        ok: true,
        value: { connectorToken: key, expiresAt: Date.now() + KEY_TOKEN_LIFETIME_MS }
      }
    }
  }
}

/** What the connector is built from on this host, or null for no connector. */
export function forkConnectorCloudAccess(
  auth: ReturnType<typeof getOrcaCloudAuthConfig>,
  userDataPath: string,
  env: NodeJS.ProcessEnv,
  packaged: boolean
): ConnectorAccess | null {
  const provider = currentForkCloudProvider()
  if (provider === 'none') {
    return null
  }
  if (provider === 'blackfish') {
    const origin = blackfishConnectorOrigin(env, packaged)
    if (!origin) {
      return null
    }
    if (currentKey()) {
      return hostKeyAccess(origin)
    }
    return auth.configured
      ? {
          origin,
          account: () => connectorAccount(userDataPath),
          ...desktopConnectorCredentials(auth.config, userDataPath)
        }
      : null
  }
  if (!auth.configured) {
    return null
  }
  return {
    origin: resolveConnectorOrigin(env, packaged),
    account: () => connectorAccount(userDataPath),
    ...desktopConnectorCredentials(auth.config, userDataPath)
  }
}
