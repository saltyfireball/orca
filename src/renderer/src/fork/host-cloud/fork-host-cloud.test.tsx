// @vitest-environment happy-dom
// BAD-1944: the Share dialog of a bot on a paired server. Its footer, the host's account store, the
// sign-in follower and the cloud switch are the real ones; only the server's RPC answers are stood in
// (callRuntimeRpc), and whether the server is verified with the approve-in-browser capability.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeBot } from '@/components/automations/automations-page-fixtures'
import { stampBotHost } from '@/lib/bot-catalog-snapshot'
import type { BotShareCandidateState } from '@/components/bots/sharing/use-bot-share-candidate'
import { toRuntimeExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import type {
  OrcaAccountServerStatus,
  OrcaAccountSignInStatus
} from '../../../../shared/orca-account-server-sign-in'
import { isForkCloudProvider, type ForkCloudProvider } from '../../../../shared/fork/stably-cloud'

const { rpc, openUrl } = vi.hoisted(() => ({
  rpc: vi.fn(),
  openUrl: vi.fn()
}))

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc: rpc }))
vi.mock('@/lib/bot-host-status', () => ({
  useBotHostVerified: () => true,
  useBotHostHas: () => true
}))
vi.mock('@/components/bots/hosts/use-bot-host-label', () => ({
  useBotHostLabel: (hostId: string) => (hostId === 'local' ? null : 'build-box')
}))
vi.mock('@/lib/browser/navigation/http-link-routing', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  openSystemHttpLinkReportingOutcome: openUrl
}))

const { useAppStore } = await import('@/store')
const { Footer } = await import('@/components/bots/sharing/BotShareFooter')
const { resolveWaitingSignInPrompt } = await import('@/lib/bot-host-orca-account-browser')
const { resetForkHostCloudForTests } = await import('./fork-host-cloud-link')
const { cancelBotHostSignIn, refreshBotHostOrcaAccount } =
  await import('@/lib/bot-host-orca-account')

const HOST = toRuntimeExecutionHostId('env-1')
const LOGIN = 'https://login.blackfish.example'

// Stamped with its server the way the bot listing does.
const remoteBot = stampBotHost(HOST, makeBot({ id: 'bot-1', name: 'Helper' }))
const localBot = makeBot({ id: 'bot-1', name: 'Helper' })

const candidate: BotShareCandidateState = {
  candidate: null,
  selection: {},
  note: '',
  setNote: () => {},
  committed: false,
  building: false,
  keepEdits: () => {},
  error: null,
  select: async () => null,
  rebuild: () => {}
}

let server: { provider: ForkCloudProvider | undefined; state: OrcaAccountServerStatus['state'] }

function status(): OrcaAccountServerStatus {
  return {
    state: server.state,
    storage: { kind: 'os-keychain' },
    ...(server.provider ? { cloudProvider: server.provider } : {})
  }
}

function signInLink(provider: ForkCloudProvider): string {
  return provider === 'orca'
    ? 'https://login.onorca.dev/server-sign-in?request=r1'
    : `${LOGIN}/server-sign-in?request=r1`
}

function waitingFlow(
  verificationUrl = signInLink(server.provider ?? 'orca')
): OrcaAccountSignInStatus {
  return {
    flowId: 'flow-1',
    revision: 1,
    phase: 'waiting',
    provider: 'sign-in',
    prompt: {
      kind: 'approve-in-browser',
      verificationUrl,
      userCode: 'ABCD-1234',
      machineLabel: 'build-box',
      expiresAt: Date.now() + 600_000
    }
  }
}

beforeEach(() => {
  resetForkHostCloudForTests()
  server = { provider: 'orca', state: 'signed-out' }
  useAppStore.setState({
    settings: {
      ...getDefaultSettings('/home/test'),
      forkCloudProvider: 'blackfish',
      forkCloudDomain: 'blackfish.example'
    },
    orcaProfileAuthStatus: {
      activeProfileId: 'profile-1',
      configured: true,
      signInOrigin: LOGIN,
      state: 'connected',
      persistence: 'encrypted'
    }
  })
  openUrl.mockResolvedValue(true)
  rpc.mockImplementation(async (_target: unknown, method: string, params: unknown) => {
    switch (method) {
      case 'orcaAccount.status':
        return status()
      case 'fork.settings.update': {
        const provider: unknown = Reflect.get(
          Reflect.get(Object(params), 'set'),
          'forkCloudProvider'
        )
        server.provider = isForkCloudProvider(provider) ? provider : undefined
        return { applied: true, changes: [], rejected: [] }
      }
      case 'orcaAccount.signIn.start':
        return waitingFlow()
      case 'orcaAccount.signIn.wait':
        return new Promise(() => {})
      case 'orcaAccount.signIn.cancel':
        return {}
      default:
        throw new Error(`unexpected ${method}`)
    }
  })
})

afterEach(() => {
  // The host's sign-in is module state, as in the app: end the one a test left waiting.
  cancelBotHostSignIn(HOST)
  cleanup()
  vi.clearAllMocks()
})

function renderFooter(onReload = vi.fn()) {
  render(
    <Footer
      bot={remoteBot}
      state={candidate}
      read={{ kind: 'signIn' }}
      link={null}
      phase={{ kind: 'idle' }}
      error={null}
      secret={null}
      upToDate={null}
      start="open"
      onPublish={() => {}}
      onStop={() => {}}
      setPhase={() => {}}
      onReload={onReload}
      onClose={() => {}}
    />
  )
  return onReload
}

const calls = (method: string) => rpc.mock.calls.filter((call) => call[1] === method)

describe('Share on a bot of a paired server', () => {
  it('says the server is on another cloud and switches it with one click, never signing this computer in', async () => {
    renderFooter()
    await screen.findByText(
      'build-box uses Orca Cloud, and this computer uses Blackfish Cloud. Its sign-in and share links would go to Orca Cloud.'
    )
    expect(screen.queryByText('Sign in to publish')).toBeNull()

    fireEvent.click(screen.getByText('Use Blackfish Cloud on build-box'))
    await screen.findByText('Sign in on build-box')
    expect(calls('fork.settings.update')[0]?.[2]).toEqual({
      set: { forkCloudProvider: 'blackfish' }
    })

    fireEvent.click(screen.getByText('Sign in on build-box'))
    await waitFor(() => expect(openUrl).toHaveBeenCalledWith(signInLink('blackfish')))
    expect(calls('orcaAccount.signIn.start')[0]?.[2]).toEqual({
      approveInBrowser: true,
      switchAccount: false
    })
    expect(screen.queryByText('Sign in to publish')).toBeNull()
  })

  // BAD-1949: the browser page asks to match a code; it shows here, set off, on a row of its own.
  it('shows the code the server approval page asks to match while it waits', async () => {
    server.provider = 'blackfish'
    renderFooter()
    fireEvent.click(await screen.findByText('Sign in on build-box'))
    const code = await screen.findByText('ABCD-1234', { selector: 'code' })
    expect(openUrl).toHaveBeenCalledWith(signInLink('blackfish'))
    expect(code.closest('[role="status"]')?.textContent).toContain(
      'Check the page shows ABCD-1234.'
    )
    // Its own row across the footer, not the button's place beside Cancel.
    expect(code.closest('.basis-full')).not.toBeNull()
    expect(screen.queryByText('Sign in on build-box')).toBeNull()
    expect(screen.getAllByText('ABCD-1234')).toHaveLength(1)

    const row = code.closest<HTMLElement>('.basis-full')
    if (!row) {
      throw new Error('no row')
    }
    fireEvent.click(within(row).getByText('Cancel'))
    await screen.findByText('Sign in on build-box')
    expect(screen.queryByText('ABCD-1234')).toBeNull()
    expect(calls('orcaAccount.signIn.cancel')[0]?.[2]).toEqual({ flowId: 'flow-1' })
  })

  it('reads the link again once the server is signed in', async () => {
    server.provider = 'blackfish'
    const onReload = renderFooter()
    await screen.findByText('Sign in on build-box')
    expect(onReload).not.toHaveBeenCalled()
    server.state = 'signed-in'
    await act(() => refreshBotHostOrcaAccount(HOST, { fresh: true }))
    expect(onReload).toHaveBeenCalledTimes(1)
  })

  it('an older server that does not say its cloud is known by the link it sends', async () => {
    server.provider = undefined
    renderFooter()
    await screen.findByText('Sign in on build-box')
    const action = await resolveWaitingSignInPrompt(
      HOST,
      waitingFlow(signInLink('orca')),
      false,
      null
    )
    // The follower names the host from the store (its environment id here).
    expect(action).toEqual({
      kind: 'fail',
      error: expect.stringContaining(
        'uses Orca Cloud, and this computer uses Blackfish Cloud. Its sign-in and share links would go to Orca Cloud.'
      )
    })
    expect(openUrl).not.toHaveBeenCalled()
    await screen.findByText('Use Blackfish Cloud on build-box')
  })

  it('a bot on this computer keeps this computer’s own sign-in', () => {
    render(
      <Footer
        bot={localBot}
        state={candidate}
        read={{ kind: 'signIn' }}
        link={null}
        phase={{ kind: 'idle' }}
        error={null}
        secret={null}
        upToDate={null}
        start="open"
        onPublish={() => {}}
        onStop={() => {}}
        setPhase={() => {}}
        onReload={() => {}}
        onClose={() => {}}
      />
    )
    expect(screen.getByText('Sign in to publish')).toBeTruthy()
    expect(calls('orcaAccount.status')).toHaveLength(0)
  })
})
