// BAD-1865: the settings row for Orca's own copy says when the newer release it waits for installs,
// and keeps the menu's Update to, which installs at once.
import { describe, expect, it } from 'vitest'
import type { ManagedRuntimeInstallState } from '../../../../shared/agent-launch/installation/managed-runtime-install'
import { managedRuntimeInstallView } from '@/components/managed-runtime/managed-runtime-install-view'

const t = (_key: string, fallback: string, values?: Record<string, unknown>) =>
  fallback.replace(/\{\{(\w+)\}\}/g, (_match, name: string) => String(values?.[name] ?? ''))

const behind: ManagedRuntimeInstallState = {
  agent: 'example',
  program: 'cli',
  revision: 1,
  available: true,
  version: '2.1.8',
  installedVersion: '2.1.7',
  installedCurrent: false,
  updatesAutomatically: true,
  source: 'managed',
  operation: null
}

describe("Orca's own copy waiting a day for a release (BAD-1865)", () => {
  it('names the release and when it installs, and keeps Update to', () => {
    const installAt = Date.UTC(2026, 11, 15, 9)
    const view = managedRuntimeInstallView(
      { kind: 'known', state: { ...behind, forkWaiting: { version: '2.1.8', installAt } } },
      'Example CLI',
      false,
      t
    )
    expect(view.status).toBe('Installed by Orca · 2.1.7')
    expect(view.note).toMatch(
      /^Updates to 2\.1\.8 after .+, a day after this computer first saw it\.$/
    )
    expect(view.menuAction).toEqual({ kind: 'install', label: 'Update to 2.1.8' })
  })

  it('says nothing more without a waiting release', () => {
    const view = managedRuntimeInstallView(
      { kind: 'known', state: behind },
      'Example CLI',
      false,
      t
    )
    expect(view.note).toBeNull()
  })
})
