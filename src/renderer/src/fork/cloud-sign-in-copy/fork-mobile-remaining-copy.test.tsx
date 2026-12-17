// @vitest-environment happy-dom
// BAD-1935, after BAD-1931: with forkCloudProvider blackfish the Mobile download step's QR line, the
// app rail's Mobile button and Settings > Mobile's pane for another host name Blackfish (Blackfish
// Mobile, Blackfish Relay, a Blackfish account); with orca they keep upstream's words. Each is read
// through the upstream component that shows it, so undoing a hook fails here. The remote pane's
// host, RPC and sign-in hooks are stood in; its words and the provider hook are real.
import { cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ForkCloudProvider } from '../../../../shared/fork/stably-cloud'
import type { MobileRelayMintFailure } from '../../../../shared/remote-runtime/relay/mobile-relay-mint-failure'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import { useAppStore } from '../../store/index'
import { TooltipProvider } from '../../components/ui/tooltip'

type RemoteState = {
  capable: boolean
  unavailable: { reason: string; guidance: string; relayFailure?: MobileRelayMintFailure } | null
  pairingUrl: string | null
}
const remote = vi.hoisted(() => ({
  state: { capable: true, unavailable: null, pairingUrl: null } as RemoteState
}))

vi.mock('../../components/settings/mobile/pairing/use-remote-mobile-pairing', () => ({
  useRemoteMobilePairing: () => ({
    connectionMode: 'automatic',
    qrDataUrl: null,
    pairingUrl: remote.state.pairingUrl,
    qrExpiresAt: null,
    direct: false,
    unavailable: remote.state.unavailable,
    loading: false,
    qrSize: null,
    qrError: false,
    devices: [],
    generateOffer: async () => {},
    changeConnectionMode: () => {}
  })
}))
vi.mock(
  import('../../store/slices/runtime-status/views/use-runtime-status-view'),
  async (importOriginal) => ({
    ...(await importOriginal()),
    useRuntimeHostStatusSelector: (() => true) as never
  })
)
vi.mock('../../lib/bot-host-status', () => ({
  useBotHostVerified: () => true,
  useBotHostHas: () => remote.state.capable
}))
vi.mock('../../lib/bot-host-orca-account', () => ({
  cancelBotHostSignIn: () => {},
  startBotHostSignIn: async () => {},
  useBotHostSignIn: () => ({ phase: 'idle' })
}))
vi.mock('../../components/bots/bot-host-sign-in-from-here', () => ({
  BotHostSignInBlocked: () => null,
  useBotHostSignInFromHere: () => 'start'
}))
vi.mock('../../components/settings/mobile/pairing/mobile-qr-auto-generate', () => ({
  useAutoGenerateMobileQr: () => {}
}))
vi.mock('../../components/settings/mobile/pairing/MobilePairingQrSection', () => ({
  MobilePairingQrSection: () => null
}))
// happy-dom lays nothing out, so the rail is given room for every page (as AppRail.reveal-focus.test does).
vi.mock(import('../../components/app-rail/AppRailMoreMenu'), async (importOriginal) => ({
  ...(await importOriginal()),
  useAppRailSlotCapacity: () => Number.POSITIVE_INFINITY
}))
vi.mock('../../components/settings/mobile/pairing/MobilePairedDevicesSection', () => ({
  MobilePairedDevicesSection: () => null
}))

import { RemoteMobilePairingPane } from '../../components/settings/mobile/pairing/RemoteMobilePairingPane'
import { HeroFlow } from '../../components/mobile/MobileHero'
import { AppRail } from '../../components/app-rail/AppRail'

const initial = useAppStore.getState()
const noop = (): void => {}

function choose(provider: ForkCloudProvider): void {
  useAppStore.setState(initial, true)
  useAppStore.setState({
    settings: { ...getDefaultSettings('/home/test'), forkCloudProvider: provider },
    runtimeEnvironments: [{ id: 'env-1', name: 'build box' } as never]
  })
}

function failure(code: string): MobileRelayMintFailure {
  return { code, stage: 'create_pairing_relay', message: code }
}

function remotePaneText(state: RemoteState): string {
  remote.state = state
  const { container } = render(<RemoteMobilePairingPane environmentId="env-1" />)
  const text = container.textContent ?? ''
  cleanup()
  return text
}

/** Every line of the pane that names Orca upstream: update, Relay option, signed out, not included, relay only. */
function allRemoteLines(): string {
  return [
    remotePaneText({ capable: false, unavailable: null, pairingUrl: null }),
    remotePaneText({
      capable: true,
      unavailable: {
        reason: 'relay_mint_failed',
        guidance: '',
        relayFailure: failure('relay_signed_out')
      },
      pairingUrl: null
    }),
    remotePaneText({
      capable: true,
      unavailable: {
        reason: 'relay_mint_failed',
        guidance: '',
        relayFailure: failure('relay_not_entitled')
      },
      pairingUrl: 'orca://pair#sample'
    })
  ].join('\n')
}

function downloadStepText(): string {
  const { container } = render(
    <TooltipProvider>
      <HeroFlow
        stepIdx={0}
        platform="ios"
        onPlatformChange={noop}
        installQrUrl={null}
        installCopy={{ ctaLabel: 'Open App Store', url: 'https://example.test/app' }}
        onOpenAndroidInstallGuide={noop}
        onOpenInstallUrl={noop}
        onCopyInstallUrl={noop}
        pairQrDataUrl={null}
        pairingUrl={null}
        pairingQrError={false}
        relayMintFailure={null}
        onUseLan={noop}
        onRetryRelay={noop}
        onCopyRelayDiagnostics={noop}
        pairLoading={false}
        connectionMode="local-only"
        onConnectionModeChange={noop}
        onRegeneratePairing={noop}
        canGeneratePairing
        onCopyPairingCode={noop}
        networkInterfaces={[]}
        customAddresses={[]}
        selectedAddress={undefined}
        selectedAddressIsCustom={false}
        onSelectedAddressChange={noop}
        onCustomAddressSelect={noop}
        onCustomAddressRemove={noop}
        beforeCustomAddressChange={async () => true}
        onRefreshNetworkInterfaces={noop}
        refreshingNetworkInterfaces={false}
        onBack={noop}
        onContinue={noop}
      />
    </TooltipProvider>
  )
  return container.querySelector('.mp-lead-sm')?.textContent ?? ''
}

function railMobileLabel(): string | null {
  useAppStore.setState({
    settings: {
      ...useAppStore.getState().settings!,
      experimentalAppRail: true,
      showMobileButton: true
    }
  })
  render(
    <TooltipProvider>
      <AppRail listVisible />
    </TooltipProvider>
  )
  return document.querySelector('[data-app-rail-item="mobile"]')?.getAttribute('aria-label') ?? null
}

beforeEach(() => {
  Object.assign(window, {
    api: {
      mobile: {
        onRelayStatusChanged: () => noop,
        getRelayStatus: async () => ({ status: 'offline' })
      },
      orcaProfiles: {
        authStatus: async () => ({
          activeProfileId: 'default',
          configured: true,
          state: 'connected',
          persistence: 'none'
        })
      }
    }
  })
})

afterEach(() => {
  cleanup()
  useAppStore.setState(initial, true)
})

describe('the remaining Mobile words with the provider', () => {
  it('names Blackfish with blackfish', () => {
    choose('blackfish')
    expect(downloadStepText()).toBe(
      "Scan this download QR with your phone's camera. Already have Blackfish Mobile? Continue to step 2 for the pairing QR."
    )
    cleanup()
    expect(railMobileLabel()).toBe('Blackfish Mobile')
    cleanup()
    const lines = allRemoteLines()
    expect(lines).toContain('Update Blackfish on build box to pair a phone from here.')
    expect(lines).toContain('Blackfish Relay')
    expect(lines).toContain("Uses build box's Blackfish account.")
    expect(lines).toContain('build box needs to sign in to Blackfish for Relay.')
    expect(lines).toContain('Sign build box in to Blackfish')
    expect(lines).toContain(
      "Blackfish Relay isn't included with the Blackfish account build box is signed in to."
    )
    expect(lines).toContain('your phone connects through Blackfish Relay.')
    expect(lines).not.toContain('Orca')
  })

  it("keeps upstream's words with orca", () => {
    choose('orca')
    expect(downloadStepText()).toContain('Already have Orca Mobile?')
    cleanup()
    expect(railMobileLabel()).toBe('Orca Mobile')
    cleanup()
    const lines = allRemoteLines()
    expect(lines).toContain('Update Orca on build box to pair a phone from here.')
    expect(lines).toContain('Orca Relay')
    expect(lines).toContain('Sign build box in to Orca')
    expect(lines).not.toContain('Blackfish')
  })
})
