// @vitest-environment happy-dom
// Sign-in prompts follow the cloud provider (BAD-1907): with forkCloudProvider blackfish the
// signed-out card and the account menu name Blackfish and never ask to sign in "again as" the
// account a saved link names (the old Orca account after a provider switch); with orca they keep
// the stock words (the Orca account settings pane's button too); with none the card does not show. The card's button starts the real store
// action, which asks main to sign in (main's sign-in page per provider is checked in
// src/main/fork/stably-cloud/stably-cloud-provider.test.ts and fork-cloud-sign-in-switch.test.ts).
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { createRef } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getDefaultUIState } from '../../../../shared/orca-profiles/constants'
import type { OrcaProfileAuthStatus } from '../../../../shared/orca-profiles/orca-profiles'
import { forkCloudProvider, type ForkCloudProvider } from '../../../../shared/fork/stably-cloud'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { useAppStore } from '../../store/index'
import { UnexpectedSignoutCard } from '../../components/unexpected-signout/UnexpectedSignoutCard'
import { AppRailAccountMenuContent } from '../../components/app-rail/AppRailAccountMenuContent'
import { DropdownMenu } from '../../components/ui/dropdown-menu'
import { OrcaAccountSettingsPane } from '../../components/settings/accounts/orca/OrcaAccountSettingsPane'

const initial = useAppStore.getState()
const OLD_EMAIL = 'old-account@example.test'

const RECONNECT: OrcaProfileAuthStatus = {
  activeProfileId: 'local-default',
  configured: true,
  state: 'reconnect-required',
  persistence: 'none',
  cloud: {
    cloudProfileId: 'cp-sample-1',
    userId: 'user-sample-1',
    email: OLD_EMAIL,
    linkedAt: 1_700_000_000_000,
    unexpectedSignoutEventId: 'event-sample-1'
  }
}

const connectCurrent = vi.fn()

function launch(provider: ForkCloudProvider): void {
  Reflect.set(window, 'api', {
    ui: { set: vi.fn(async () => {}) },
    orcaProfiles: { authStatus: vi.fn(async () => RECONNECT), connectCurrent },
    settings: {
      set: vi.fn(async (updates: Partial<GlobalSettings>) => ({
        ...useAppStore.getState().settings,
        ...updates
      }))
    }
  })
  useAppStore.setState(initial, true)
  useAppStore.getState().hydratePersistedUI(getDefaultUIState(), 'startup')
  useAppStore.setState({
    persistedUIReady: true,
    orcaProfileAuthStatus: RECONNECT,
    settings: { forkCloudProvider: provider } as unknown as GlobalSettings
  })
}

async function flush(): Promise<void> {
  await act(async () => {
    for (let i = 0; i < 5; i++) {
      await Promise.resolve()
    }
  })
}

beforeEach(() => {
  connectCurrent.mockReset()
  connectCurrent.mockResolvedValue({ status: 'cancelled', auth: RECONNECT })
})

afterEach(() => {
  cleanup()
  useAppStore.setState(initial, true)
})

describe('the signed-out card', () => {
  it('with the provider blackfish is a plain Blackfish sign-in prompt, with no old email', async () => {
    launch('blackfish')
    render(<UnexpectedSignoutCard />)
    expect(await screen.findByText('Sign in to Blackfish Cloud')).toBeTruthy()
    const card = screen.getByRole('complementary')
    fireEvent.click(screen.getByRole('button', { name: 'What you get back' }))
    expect(card.textContent).not.toContain("You've been signed out")
    expect(card.textContent).not.toContain(OLD_EMAIL)
    expect(card.textContent).not.toMatch(/again/i)
    // The one Orca is the BAD-1956 switch to Orca Cloud.
    expect(card.textContent?.replace('Use Orca Cloud instead', '')).not.toMatch(/\bOrca\b/)
    expect(screen.getByRole('button', { name: 'Use Orca Cloud instead' })).toBeTruthy()
    expect(card.textContent).toContain('Blackfish Relay')

    fireEvent.click(screen.getByRole('button', { name: 'Sign in to Blackfish with GitHub' }))
    // v1.4.313 loads the sign-in actions on their first call.
    await vi.waitFor(() => expect(connectCurrent).toHaveBeenCalledTimes(1))
  })

  it('with the provider orca keeps the stock words and the saved email', async () => {
    launch('orca')
    render(<UnexpectedSignoutCard />)
    expect(await screen.findByText("You've been signed out")).toBeTruthy()
    expect(screen.getByRole('complementary').textContent).toContain(`Sign in again as ${OLD_EMAIL}`)
    expect(screen.getByRole('button', { name: 'Sign in to Orca Cloud' })).toBeTruthy()
  })

  it('with the provider none does not show', async () => {
    launch('none')
    render(<UnexpectedSignoutCard />)
    await flush()
    await flush()
    expect(screen.queryByRole('complementary')).toBeNull()
    expect(screen.queryByText(/Sign in/)).toBeNull()
  })
})

function renderMenu(): void {
  render(
    <DropdownMenu open>
      <AppRailAccountMenuContent
        account={null}
        help={{ itemProps: { onOpenFeedback: () => {} } } as never}
        milestones={null}
        settingsActive={false}
        settingsLabel="Settings"
        onOpenSettings={() => {}}
        onRequestSignOut={() => {}}
        triggerRef={createRef()}
        viewAtOpenRef={createRef()}
      />
    </DropdownMenu>
  )
}

describe('the account menu', () => {
  it('names the cloud it signs in to, never Sign in again (BAD-1956)', () => {
    launch('blackfish')
    renderMenu()
    expect(screen.getByRole('menuitem', { name: 'Sign in to Blackfish Cloud' })).toBeTruthy()
    expect(screen.queryByText('Sign in again')).toBeNull()
    cleanup()
    launch('orca')
    renderMenu()
    expect(screen.getByRole('menuitem', { name: 'Sign in to Orca Cloud' })).toBeTruthy()
  })
})

describe('the Orca account settings pane', () => {
  it('names the cloud it signs in to, and offers the other one (BAD-1956)', async () => {
    launch('blackfish')
    const { unmount } = render(<OrcaAccountSettingsPane />)
    expect(screen.getByRole('button', { name: 'Sign in to Blackfish Cloud' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Use Orca Cloud instead' }))
    await vi.waitFor(() => expect(forkCloudProvider(useAppStore.getState().settings)).toBe('orca'))
    unmount()
    launch('orca')
    render(<OrcaAccountSettingsPane />)
    expect(screen.getByRole('button', { name: 'Sign in to Orca Cloud' })).toBeTruthy()
  })
})
