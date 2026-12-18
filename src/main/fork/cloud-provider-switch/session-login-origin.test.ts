// BAD-1972: the relay and connector keep the auth config they started with until the next launch.
// After a provider switch in a running app, they sent the new provider's sign-in to the old
// provider's login, which answered 401 invalid_refresh_token for a token it never issued, and the
// app signed the person out minutes after every sign-in. Real wiring: two local sign-in services,
// the real sign-in commit, the connector's token mint and the relay's auth reader.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { desktopConnectorTokenMint } from '../../connector-cloud/connector-token-mint'
import { refreshOrcaCloudSession } from '../../orca-profiles/cloud-auth/profile-cloud-client'
import { beginCloudConnectAttempt } from '../../orca-profiles/cloud-auth/profile-cloud-connect-attempts'
import { getCurrentOrcaProfileAuthStatus } from '../../orca-profiles/cloud-auth/profile-cloud-service'
import { commitExchangedCloudSession } from '../../orca-profiles/cloud-session/profile-cloud-session-commit'
import { readCloudSession } from '../../orca-profiles/cloud-session/profile-cloud-session-owner'
import { readFreshOrcaCloudSession } from '../../orca-profiles/cloud-session/profile-cloud-session-refresh'
import type { OrcaCloudSession } from '../../orca-profiles/cloud-session/profile-cloud-session-store'
import {
  LocalStatefulCloudServer,
  SLEEP_FIXTURE_USER
} from '../../orca-profiles/cloud-session/local-stateful-cloud-server.test-fixture'
import { ensureActiveOrcaProfile } from '../../orca-profiles/profile-index-store'
import { publishSystemResume } from '../../power/system-power-lifecycle'
import { readRelayAuthContext } from '../../runtime/mobile-cloud-relay/authentication/relay-auth-context'

const ENV_KEYS = [
  'ORCA_CLOUD_ALLOW_PLAINTEXT_SESSION',
  'ORCA_CLOUD_API_URL',
  'ORCA_CLOUD_CLIENT_ID'
] as const

describe('a sign-in is sent only to the sign-in service that issued it (BAD-1972)', () => {
  // `current` is the provider chosen now; `previous` the one the app started with.
  let current: LocalStatefulCloudServer
  let previous: LocalStatefulCloudServer
  let userDataPath: string
  const savedEnv: Partial<Record<(typeof ENV_KEYS)[number], string>> = {}

  beforeEach(async () => {
    for (const key of ENV_KEYS) {
      savedEnv[key] = process.env[key]
    }
    process.env.ORCA_CLOUD_ALLOW_PLAINTEXT_SESSION = '1'
    process.env.ORCA_CLOUD_CLIENT_ID = 'orca-desktop'
    userDataPath = mkdtempSync(join(tmpdir(), 'orca-login-origin-'))
    current = new LocalStatefulCloudServer()
    previous = new LocalStatefulCloudServer()
    await current.start()
    await previous.start()
    process.env.ORCA_CLOUD_API_URL = current.baseUrl
    publishSystemResume()
  })

  afterEach(async () => {
    await current.stop()
    await previous.stop()
    rmSync(userDataPath, { recursive: true, force: true })
    for (const key of ENV_KEYS) {
      if (savedEnv[key] === undefined) {
        delete process.env[key]
      } else {
        process.env[key] = savedEnv[key]
      }
    }
  })

  /** Signs the active profile in on `current`, committed as a browser sign-in commits it. */
  async function signIn(): Promise<string> {
    const active = ensureActiveOrcaProfile(userDataPath)
    // The fixture has no code exchange; a rotation of its seeded token is the same answer shape.
    const exchange = await refreshOrcaCloudSession(current.authConfig(), {
      refreshToken: 'rt_gen_1'
    } as OrcaCloudSession)
    const outcome = await commitExchangedCloudSession({
      config: current.authConfig(),
      profileId: active.profile.id,
      userDataPath,
      attempt: beginCloudConnectAttempt(),
      exchange
    })
    expect(outcome.status).toBe('committed')
    return active.profile.id
  }

  function linkedCloud() {
    return ensureActiveOrcaProfile(userDataPath).profile.cloud
  }

  it('keeps the sign-in when the connector and relay still hold the previous provider', async () => {
    const profileId = await signIn()
    const sentToPrevious: string[] = []
    const recordingFetch = ((input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input)
      if (url.startsWith(previous.baseUrl)) {
        sentToPrevious.push(new URL(url).pathname)
      }
      return fetch(input, init)
    }) as typeof fetch

    // The connector built before the switch mints with the previous provider's config.
    const staleMint = desktopConnectorTokenMint(
      previous.authConfig(),
      userDataPath,
      SLEEP_FIXTURE_USER.userId,
      recordingFetch
    )
    const answer = await staleMint({ background: false })
    expect(answer.ok).toBe(false)
    // The relay built before the switch reads the session for its token request.
    expect(await readRelayAuthContext(previous.authConfig(), userDataPath)).toBeNull()

    // Neither the access token nor the refresh token went to the previous provider.
    expect(sentToPrevious).toEqual([])
    expect(previous.refreshLog).toEqual([])
    // And the person is still signed in, with no signed-out card to show.
    expect(readCloudSession(profileId, userDataPath).status).toBe('found')
    expect(getCurrentOrcaProfileAuthStatus(userDataPath).state).toBe('connected')
    expect(linkedCloud()?.unexpectedSignoutEventId).toBeUndefined()
    // The current provider's services keep working.
    expect(await readRelayAuthContext(current.authConfig(), userDataPath)).not.toBeNull()
  })

  it('keeps the stamp across a refresh, and reads a sign-in as not this provider’s after a switch', async () => {
    current.accessTokenTtlMs = 0
    const profileId = await signIn()
    current.accessTokenTtlMs = 3_600_000
    const active = ensureActiveOrcaProfile(userDataPath)
    const fresh = await readFreshOrcaCloudSession(current.authConfig(), active, userDataPath)
    expect(fresh.status).toBe('found')
    expect(current.refreshLog.map((entry) => entry.status)).toEqual([200, 200])
    const stored = readCloudSession(profileId, userDataPath)
    expect(stored.status === 'found' && stored.session.loginOrigin).toBe(current.baseUrl)
    expect(await readFreshOrcaCloudSession(previous.authConfig(), active, userDataPath)).toEqual({
      status: 'reconnect-required'
    })

    // Switched to the previous provider: this sign-in is not one there, and is kept for a switch back.
    process.env.ORCA_CLOUD_API_URL = previous.baseUrl
    expect(getCurrentOrcaProfileAuthStatus(userDataPath).state).toBe('reconnect-required')
    expect(linkedCloud()?.unexpectedSignoutEventId).toBeUndefined()
    process.env.ORCA_CLOUD_API_URL = current.baseUrl
    expect(getCurrentOrcaProfileAuthStatus(userDataPath).state).toBe('connected')
    expect(previous.refreshLog).toEqual([])
  })
})
