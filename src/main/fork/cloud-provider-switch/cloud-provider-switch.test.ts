// BAD-1908: switching forkCloudProvider and signing in on the other provider keeps every bot's
// Slack, Linear and GitHub links. Through the real wiring: the account service with the bots' D5
// guard, the code sign-in, the commit, the profile index and the session store, against stand-in
// sign-in services (the only thing stood in is the network).
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OrcaAccountService } from '../../orca-profiles/orca-account-service'
import { signInCurrentOrcaProfileWithCode } from '../../orca-profiles/cloud-auth/profile-cloud-code-sign-in'
import { getCurrentOrcaProfileAuthStatus } from '../../orca-profiles/cloud-auth/profile-cloud-service'
import { ensureActiveOrcaProfile } from '../../orca-profiles/profile-index-store'
import type { OrcaCloudAuthConfig } from '../../orca-profiles/cloud-auth/profile-cloud-auth-config'
import { botAccountSwitchBlocker } from '../../bots/chats/bot-account-switch-blocker'
import { setMainHttpClient, getMainHttpClient } from '../../network/http-client'
import { installForkStablyCloudSource } from '../stably-cloud/stably-cloud-source'
import { setSecretStore } from '../../../shared/secure-storage/secret-store'
import { makeTestBot } from '../../../shared/bots/core/bot.test-fixture'
import type { Bot } from '../../../shared/bot-types'

const ORCA_LOGIN = 'https://login.upstream.example'
const BLACKFISH_DOMAIN = 'blackfish.example'
const BLACKFISH_LOGIN = `https://login.${BLACKFISH_DOMAIN}`
const REFUSAL = /Remove these bots' connectors or move the bots first/

// The person on each provider, and strangers on each.
const PERSON_ORCA = 'user-orca-1'
const PERSON_BLACKFISH = 'acct_person'
const STRANGER_ORCA = 'user-orca-2'
const STRANGER_BLACKFISH = 'acct_stranger'

let userDataPath = ''
let signingIn = ''
let exchanges = 0
// Far ahead of any run, so no session reads as expired.
const SESSION_EXPIRES_AT = 4_102_444_800_000
let bots: Bot[] = []
const realClient = getMainHttpClient()

function config(apiBaseUrl: string): OrcaCloudAuthConfig {
  const at = (path: string): string => `${apiBaseUrl}${path}`
  return {
    apiBaseUrl,
    authorizeEndpoint: at('/v1/desktop/auth/authorize'),
    sessionEndpoint: at('/v1/desktop/auth/session'),
    refreshEndpoint: at('/v1/desktop/auth/refresh'),
    capabilitiesEndpoint: at('/v1/desktop/auth/capabilities'),
    profileEndpoint: at('/v1/desktop/auth/profile'),
    orgEndpoint: at('/v1/desktop/auth/org'),
    logoutEndpoint: at('/v1/desktop/auth/logout'),
    relayTokenEndpoint: at('/v1/desktop/auth/relay-token'),
    connectorTokenEndpoint: at('/v1/desktop/auth/connector-token'),
    relayDirectorUrl: 'https://relay.upstream.example',
    clientId: 'orca-desktop',
    scope: 'openid'
  }
}

/** A sign-in service that redeems any code as whoever `signingIn` names. */
function standInSignIn(): void {
  setMainHttpClient({
    ...realClient,
    fetch: async (url: string) => {
      if (!url.endsWith('/v1/desktop/auth/session')) {
        return Response.json({})
      }
      return Response.json({
        accessToken: `access-${signingIn}`,
        refreshToken: `refresh-${signingIn}-${(exchanges += 1)}`,
        expiresAt: SESSION_EXPIRES_AT,
        cloud: {
          cloudProfileId: `cp-${signingIn}`,
          userId: signingIn,
          email: `${signingIn}@example.test`
        },
        capabilities: {}
      })
    }
  })
}

function chooseProvider(provider: 'orca' | 'blackfish'): void {
  installForkStablyCloudSource(() =>
    provider === 'orca'
      ? { forkCloudProvider: 'orca' }
      : { forkCloudProvider: 'blackfish', forkCloudDomain: BLACKFISH_DOMAIN }
  )
}

const code = {
  code: 'c',
  codeVerifier: 'v',
  nonce: 'n',
  redirectUri: 'https://code.example.test/done',
  state: 's'
}

function accountService(): OrcaAccountService {
  return new OrcaAccountService({
    openBrowser: async () => {},
    userDataPath: () => userDataPath,
    accountBoundLinks: botAccountSwitchBlocker({
      bots: () => ({ list: () => bots }),
      profileId: () => ensureActiveOrcaProfile(userDataPath).profile.id
    })
  })
}

async function signIn(
  account: OrcaAccountService,
  provider: 'orca' | 'blackfish',
  userId: string
): Promise<Awaited<ReturnType<OrcaAccountService['signInWithCode']>>> {
  chooseProvider(provider)
  signingIn = userId
  return account.signInWithCode(config(provider === 'orca' ? ORCA_LOGIN : BLACKFISH_LOGIN), code)
}

function signedInAs(): string | undefined {
  return getCurrentOrcaProfileAuthStatus(userDataPath).cloud?.userId
}

/** Bots with Slack, Linear and GitHub links made under `owner` (one GitHub link with no owner). */
function botsLinkedBy(owner: string): Bot[] {
  return [
    makeTestBot({
      id: 'bot-a',
      name: 'Harbor',
      slack: { appId: 'A1', teamId: 'T1', ownerUserId: owner },
      linear: { workspaceId: 'L1', workspaceName: 'Tides', ownerUserId: owner }
    }),
    makeTestBot({
      id: 'bot-b',
      name: 'Lighthouse',
      github: { ownerUserId: owner }
    }),
    makeTestBot({
      id: 'bot-c',
      name: 'Anchor',
      github: {}
    })
  ]
}

describe('a cloud provider switch keeps bot connectors (BAD-1908)', () => {
  beforeEach(() => {
    userDataPath = mkdtempSync(join(tmpdir(), 'provider-switch-'))
    setSecretStore({
      isEncryptionAvailable: () => true,
      encryptString: (value) => Buffer.from(`sealed:${value}`),
      decryptString: (cipher) => cipher.toString().slice('sealed:'.length),
      describeProtectionGap: () => null,
      describeSealing: () => ({ kind: 'os-keychain' })
    })
    standInSignIn()
    // The person signed in on upstream Orca with a build that recorded no provider.
    chooseProvider('orca')
    signingIn = PERSON_ORCA
    return signInCurrentOrcaProfileWithCode(userDataPath, config(ORCA_LOGIN), code).then(
      (result) => {
        expect(result.status).toBe('connected')
        bots = botsLinkedBy(PERSON_ORCA)
      }
    )
  })

  afterEach(() => {
    setMainHttpClient(null)
    installForkStablyCloudSource(() => ({}))
    rmSync(userDataPath, { recursive: true, force: true })
  })

  it('signs in on Blackfish with every link kept, and back on Orca the same way', async () => {
    const account = accountService()
    const before = structuredClone(bots)

    const toBlackfish = await signIn(account, 'blackfish', PERSON_BLACKFISH)
    expect(toBlackfish).toMatchObject({ status: 'connected' })
    expect(signedInAs()).toBe(PERSON_BLACKFISH)
    expect(bots).toEqual(before)

    // A link made while on Blackfish belongs to the Blackfish account.
    bots = [
      ...bots,
      makeTestBot({
        id: 'bot-d',
        name: 'Buoy',
        linear: { workspaceId: 'L2', workspaceName: 'Reefs', ownerUserId: PERSON_BLACKFISH }
      })
    ]
    const withNew = structuredClone(bots)

    const backToOrca = await signIn(account, 'orca', PERSON_ORCA)
    expect(backToOrca).toMatchObject({ status: 'connected' })
    expect(signedInAs()).toBe(PERSON_ORCA)
    expect(bots).toEqual(withNew)

    // And over again: each provider's account is the person's.
    expect(await signIn(account, 'blackfish', PERSON_BLACKFISH)).toMatchObject({
      status: 'connected'
    })
    expect(signedInAs()).toBe(PERSON_BLACKFISH)
  })

  it('still refuses another account on the same provider', async () => {
    const account = accountService()

    const strangerOnOrca = await signIn(account, 'orca', STRANGER_ORCA)
    expect(strangerOnOrca).toMatchObject({
      status: 'failed',
      error: expect.stringMatching(REFUSAL)
    })
    expect(signedInAs()).toBe(PERSON_ORCA)

    expect(await signIn(account, 'blackfish', PERSON_BLACKFISH)).toMatchObject({
      status: 'connected'
    })
    const strangerOnBlackfish = await signIn(account, 'blackfish', STRANGER_BLACKFISH)
    expect(strangerOnBlackfish).toMatchObject({
      status: 'failed',
      error: expect.stringMatching(REFUSAL)
    })
    expect(signedInAs()).toBe(PERSON_BLACKFISH)

    // Back on Orca, a stranger there is still refused, Blackfish links included.
    expect(await signIn(account, 'orca', PERSON_ORCA)).toMatchObject({ status: 'connected' })
    bots = botsLinkedBy(PERSON_BLACKFISH)
    const strangerAfter = await signIn(account, 'orca', STRANGER_ORCA)
    expect(strangerAfter).toMatchObject({ status: 'failed', error: expect.stringMatching(REFUSAL) })
    expect(signedInAs()).toBe(PERSON_ORCA)
  })

  it('keeps the provider record across a sign-out and a relaunch', async () => {
    // A link with no owner belongs to whoever is signed in, so after a sign-out only owned ones count.
    bots = botsLinkedBy(PERSON_ORCA).filter((bot) => bot.id !== 'bot-c')
    const before = accountService()
    expect(await signIn(before, 'blackfish', PERSON_BLACKFISH)).toMatchObject({
      status: 'connected'
    })
    await before.signOut()
    expect(signedInAs()).toBeUndefined()
    await vi.waitFor(() =>
      expect(readFileSync(join(userDataPath, 'fork-cloud-accounts.json'), 'utf8')).toContain(
        PERSON_BLACKFISH
      )
    )

    // The app again, reading the record from disk.
    const account = accountService()

    expect(await signIn(account, 'orca', STRANGER_ORCA)).toMatchObject({
      status: 'failed',
      error: expect.stringMatching(REFUSAL)
    })
    expect(await signIn(account, 'orca', PERSON_ORCA)).toMatchObject({ status: 'connected' })
  })
})
