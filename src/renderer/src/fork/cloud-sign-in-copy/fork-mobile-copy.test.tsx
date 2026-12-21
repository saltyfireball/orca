// @vitest-environment happy-dom
// The Mobile page and Relay pairing follow the cloud provider (BAD-1931): with forkCloudProvider
// blackfish the pairing step's Relay option, its beta line and its failure notice, and the Mobile
// page's intro, paired list and phone mock name Blackfish; with orca they keep upstream's words.
// Each is read through the upstream component that shows it, so undoing a hook fails here.
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ForkCloudProvider } from '../../../../shared/fork/stably-cloud'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import type { MobileRelayMintFailure } from '../../../../shared/remote-runtime/relay/mobile-relay-mint-failure'
import { useAppStore } from '../../store/index'
import { TooltipProvider } from '../../components/ui/tooltip'
import { MobileHeroPairingStep } from '../../components/mobile/MobileHeroPairingStep'
import { MobileRelayMintFailureNotice } from '../../components/mobile/mobile-relay-mint-failure-notice'
import { MobileRelayBetaNotice } from '../../components/mobile/pairing/MobileRelayBetaNotice'
import { HeroIntro } from '../../components/mobile/MobileHeroIntro'
import { HeroPaired } from '../../components/mobile/MobileHeroPairedDevices'
import { HomeSlide } from '../../components/mobile/slides/HomeSlide'

const initial = useAppStore.getState()
const noop = (): void => {}
const copied = async (): Promise<boolean> => true

function choose(provider: ForkCloudProvider): void {
  useAppStore.setState(initial, true)
  useAppStore.setState({ settings: { forkCloudProvider: provider } as unknown as GlobalSettings })
}

const notEntitled: MobileRelayMintFailure = {
  code: 'relay_not_entitled',
  stage: 'create_pairing_relay',
  message: 'not entitled'
}

function pairingStepText(): string {
  const { container } = render(
    <TooltipProvider>
      <MobileHeroPairingStep
        pairQrDataUrl={null}
        pairingUrl={null}
        pairingQrError
        relayMintFailure={notEntitled}
        onUseLan={noop}
        onRetryRelay={noop}
        onCopyRelayDiagnostics={copied}
        pairLoading={false}
        connectionMode="automatic"
        onConnectionModeChange={noop}
        onRegeneratePairing={noop}
        canGeneratePairing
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
      />
    </TooltipProvider>
  )
  return container.textContent ?? ''
}

function noticeText(failure: MobileRelayMintFailure): string {
  render(
    <MobileRelayMintFailureNotice
      failure={failure}
      onUseLan={noop}
      onRetry={noop}
      onCopyDiagnostics={copied}
    />
  )
  return screen.getByTestId('relay-mint-failure-notice').textContent ?? ''
}

function mobilePageText(): string {
  const { container } = render(
    <>
      <HeroIntro onStart={noop} />
      <HeroPaired
        devices={[{ deviceId: 'd1', name: 'Sample phone', pairedAt: 0 } as never]}
        onPairAnother={noop}
        onRevoke={noop}
        revokingDeviceIds={[]}
      />
      <HomeSlide tapping={false} />
      <MobileRelayBetaNotice />
    </>
  )
  return container.textContent ?? ''
}

// The preload bridge the pairing step reads its Relay status and sign-in state through.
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

describe('Relay pairing with the provider', () => {
  it('names Blackfish Relay and Blackfish Mobile with blackfish', () => {
    choose('blackfish')
    const text = pairingStepText()
    expect(text).toContain('Blackfish Relay')
    expect(text).toContain("Blackfish Relay isn't included with this Blackfish account.")
    expect(text).toContain('Open Blackfish Mobile, tap Pair Desktop, and scan the code.')
    expect(text).toContain('Copy it into Blackfish Mobile instead.')
    // The one Orca is the BAD-1956 switch to Orca Cloud beside the Relay sign-in.
    expect(text.replace('Use Orca Cloud instead', '')).not.toContain('Orca')
  })

  it("keeps upstream's words with orca", () => {
    choose('orca')
    const text = pairingStepText()
    expect(text).toContain('Orca Relay')
    expect(text).toContain('Orca Relay isn’t included with this Orca account.')
    expect(text).toContain('Open Orca Mobile, tap Pair Desktop, and scan the code.')
    expect(text).not.toContain('Blackfish')
  })

  it('the failure notice names Blackfish for each stage that names the service', () => {
    choose('blackfish')
    expect(noticeText({ ...notEntitled, stage: 'provider_missing' })).toContain(
      "Blackfish Relay isn't available on this desktop."
    )
    cleanup()
    expect(noticeText({ ...notEntitled, code: 'relay_rate_limited' })).toContain(
      'Blackfish Relay is busy.'
    )
    cleanup()
    expect(noticeText({ ...notEntitled, code: 'relay_rate_limited' })).not.toContain('Orca')
  })
})

describe('the Mobile page with the provider', () => {
  it('names Blackfish with blackfish', () => {
    choose('blackfish')
    const text = mobilePageText()
    expect(text).toContain('Blackfish Mobile')
    expect(text).toContain('Control Blackfish from your phone.')
    expect(text).toContain('Open Blackfish Mobile to pick up where you left off')
    expect(text).toContain('Blackfish Relay is in beta.')
    expect(text).not.toContain('Orca')
  })

  it("keeps upstream's words with orca", () => {
    choose('orca')
    const text = mobilePageText()
    expect(text).toContain('Orca Mobile')
    expect(text).toContain('Control Orca from your phone.')
    expect(text).toContain('Orca Relay is in beta.')
    expect(text).not.toContain('Blackfish')
  })
})
