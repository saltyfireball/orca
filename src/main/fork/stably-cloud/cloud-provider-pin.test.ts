// BAD-1956: a build that defaults to Blackfish Cloud keeps an install (or server) that is signed in to
// Orca's cloud on Orca, and starts one with no session on Blackfish. Real session files on disk.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { forkCloudProvider } from '../../../shared/fork/stably-cloud'
import { getOrcaCloudSessionPath } from '../../orca-profiles/cloud-session/profile-cloud-session-store'
import { pinForkCloudProviderAtStart } from './cloud-provider-pin'

const dirs: string[] = []

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function userData(signedInProfile?: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'cloud-provider-pin-'))
  dirs.push(dir)
  mkdirSync(join(dir, 'profiles', 'profile-empty'), { recursive: true })
  if (signedInProfile) {
    const session = getOrcaCloudSessionPath(signedInProfile, dir)
    mkdirSync(dirname(session), { recursive: true })
    writeFileSync(session, '{"sealed":"x"}')
  }
  return dir
}

function store(initial: Record<string, unknown> = {}) {
  let settings = { ...initial }
  return {
    getSettings: () => settings,
    updateSettings: (updates: Record<string, unknown>) => {
      settings = { ...settings, ...updates }
      return settings
    }
  }
}

describe('pinForkCloudProviderAtStart', () => {
  it('keeps an install signed in to Orca on Orca, once, under the Blackfish default', () => {
    const s = store()
    const dir = userData('profile-signed-in')
    expect(pinForkCloudProviderAtStart(s, dir, 'blackfish')).toBe('orca')
    expect(forkCloudProvider(s.getSettings(), 'blackfish')).toBe('orca')
    // The next start leaves the owner's (now saved) choice alone.
    expect(pinForkCloudProviderAtStart(s, dir, 'blackfish')).toBeNull()
  })

  it('starts an install with no session on Blackfish, so a later sign-in there stays Blackfish', () => {
    const s = store()
    expect(pinForkCloudProviderAtStart(s, userData(), 'blackfish')).toBe('blackfish')
    expect(forkCloudProvider(s.getSettings(), 'blackfish')).toBe('blackfish')
    // Signed in to Blackfish since: the saved choice is never read as an old Orca session.
    expect(pinForkCloudProviderAtStart(s, userData('profile-signed-in'), 'blackfish')).toBeNull()
    expect(forkCloudProvider(s.getSettings(), 'blackfish')).toBe('blackfish')
  })

  it('leaves a saved choice and builds without the Blackfish default alone', () => {
    const signedIn = userData('profile-signed-in')
    for (const saved of [{ forkCloudProvider: 'none' }, { forkStablyCloudEnabled: false }]) {
      const s = store(saved)
      expect(pinForkCloudProviderAtStart(s, signedIn, 'blackfish')).toBeNull()
      expect(s.getSettings()).toEqual(saved)
    }
    const s = store()
    expect(pinForkCloudProviderAtStart(s, signedIn, 'orca')).toBeNull()
    expect(s.getSettings()).toEqual({})
  })
})
