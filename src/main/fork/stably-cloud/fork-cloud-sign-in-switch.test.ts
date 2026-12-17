// Sign-in after a provider switch (BAD-1907): a profile still linked to an account from upstream's
// sign-in, whose session is gone, reads as reconnect-required with the Blackfish sign-in origin once
// the provider is blackfish, and the sign-in the card's button starts (connectCurrentOrcaProfile,
// through the real provider source and auth config) opens login.<domain>, not upstream's page.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { isPackaged: true, getVersion: () => '1.0.0' },
  net: { fetch: vi.fn() }
}))

import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import type { ForkStablyCloudSettings } from '../../../shared/fork/stably-cloud'
import { DEFAULT_LOCAL_ORCA_PROFILE_ID } from '../../../shared/orca-profiles/orca-profiles'
import { linkOrcaProfileToCloud } from '../../orca-profiles/cloud-auth/profile-cloud-index'
import {
  connectCurrentOrcaProfile,
  getCurrentOrcaProfileAuthStatus
} from '../../orca-profiles/cloud-auth/profile-cloud-service'
import { installForkStablyCloudSource } from './stably-cloud-source'

const DOMAIN = 'blackfish.example.test'
let userDataPath = ''

function settingsAre(settings: ForkStablyCloudSettings): void {
  installForkStablyCloudSource(() => settings)
}

async function signInPage(): Promise<string> {
  const openBrowser = vi.fn(async (_url: string) => {
    throw new Error('stop here')
  })
  await connectCurrentOrcaProfile(userDataPath, openBrowser)
  return openBrowser.mock.calls[0]![0]
}

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn())
  installFakeAppEnvironment({ isPackaged: () => true })
  userDataPath = mkdtempSync(join(tmpdir(), 'orca-cloud-switch-'))
  getCurrentOrcaProfileAuthStatus(userDataPath)
  linkOrcaProfileToCloud(
    DEFAULT_LOCAL_ORCA_PROFILE_ID,
    {
      cloudProfileId: 'cp-old',
      userId: 'user-old',
      email: 'old-account@example.test',
      linkedAt: 1_700_000_000_000
    },
    userDataPath
  )
})

afterEach(() => {
  vi.unstubAllGlobals()
  installFakeAppEnvironment()
  installForkStablyCloudSource(() => undefined)
  rmSync(userDataPath, { recursive: true, force: true })
})

describe('a profile linked through upstream sign-in, after a provider switch', () => {
  it("with blackfish signs in at login.<domain> and reports Blackfish's sign-in origin", async () => {
    settingsAre({ forkCloudProvider: 'blackfish', forkCloudDomain: DOMAIN })
    const status = getCurrentOrcaProfileAuthStatus(userDataPath)
    expect(status.state).toBe('reconnect-required')
    expect(status.signInOrigin).toBe(`https://login.${DOMAIN}`)
    expect(new URL(await signInPage()).hostname).toBe(`login.${DOMAIN}`)
  })

  it("with orca keeps upstream's sign-in page", async () => {
    settingsAre({ forkCloudProvider: 'orca' })
    expect(new URL(await signInPage()).hostname).toBe('login.onorca.dev')
  })

  it('with none is not configured, so no sign-in prompt shows', () => {
    settingsAre({ forkCloudProvider: 'none' })
    const status = getCurrentOrcaProfileAuthStatus(userDataPath)
    expect(status.configured).toBe(false)
  })
})
