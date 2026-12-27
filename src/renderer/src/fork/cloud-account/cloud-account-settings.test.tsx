// @vitest-environment happy-dom
// BAD-1956: Settings > Account and cloud (the account section near the top of Settings) holds the
// cloud provider choice, and the Settings search finds it by Blackfish, Orca, cloud, sign in and
// account. Built through the real navigation metadata and search ranking.
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { forkCloudProvider } from '../../../../shared/fork/stably-cloud'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { buildSettingsNavigationMetadata } from '@/components/settings/navigation/build-settings-navigation-metadata'
import {
  buildSettingsSearchResults,
  rankSettingsSearchResults
} from '@/components/settings/navigation/settings-search-results'
import { useAppStore } from '@/store/index'
import { ForkCloudProviderRow } from './ForkCloudProviderRow'

const initial = useAppStore.getState()

afterEach(() => {
  cleanup()
  useAppStore.setState(initial, true)
})

describe('Settings > Account and cloud', () => {
  const sections = buildSettingsNavigationMetadata({
    isMac: true,
    isWindows: false,
    isWebClient: false,
    repos: []
  })
  const results = buildSettingsSearchResults(sections, () => undefined)

  it('is the account section, under its plain name', () => {
    expect(sections.find((section) => section.id === 'orca-account')?.title).toBe(
      'Account and cloud'
    )
  })

  it.each(['Blackfish', 'Orca', 'cloud', 'sign in', 'account', 'cloud provider'])(
    'a search for %s finds it',
    (query) => {
      const hits = rankSettingsSearchResults(query, results).map((hit) => hit.section.id)
      expect(hits).toContain('orca-account')
    }
  )

  it('shows the provider row under the title the search names, and switches the cloud', async () => {
    Reflect.set(window, 'api', {
      settings: {
        set: vi.fn(async (updates: Partial<GlobalSettings>) => ({
          ...useAppStore.getState().settings,
          ...updates
        }))
      },
      orcaProfiles: { authStatus: vi.fn(async () => null) }
    })
    useAppStore.setState({
      settings: { forkCloudProvider: 'blackfish' } as unknown as GlobalSettings
    })
    render(<ForkCloudProviderRow />)
    expect(screen.getByText('Cloud provider')).toBeTruthy()
    expect(screen.getByRole('radio', { name: 'Blackfish' }).getAttribute('aria-checked')).toBe(
      'true'
    )
    fireEvent.click(screen.getByRole('radio', { name: 'Orca' }))
    await vi.waitFor(() => expect(forkCloudProvider(useAppStore.getState().settings)).toBe('orca'))
  })
})
