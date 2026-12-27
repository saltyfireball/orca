// @vitest-environment happy-dom
// BAD-1987 (FORK.md "Share a bot by GitHub username"): with the agent's host on Blackfish Cloud the
// Share dialog's Add field takes a GitHub username, and Share sends it to the host's
// bots.teamShares.add as githubLogins, which the host's own params schema takes. On Orca Cloud the
// field stays as upstream's: an email only.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ConfirmationDialogProvider } from '@/components/dismiss/confirmation/confirmation-dialog'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store'
import type { Bot } from '../../../../../shared/bot-types'
import { BotSharesSchema } from '../../../../../shared/bots/sharing/bot-team-shares'
import { BotTeamSharesAdd } from '../../../../../shared/rpc-contract/bots-team-shares-params'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { BotTeamShareDialogHost } from './BotTeamShareDialogHost'
import type * as BotHosts from '@/lib/bot-hosts'
import type * as BotCatalogSnapshot from '@/lib/bot-catalog-snapshot'

const host = vi.hoisted(() => ({ provider: 'blackfish' as 'blackfish' | 'orca' }))
const callBotRpc = vi.hoisted(() => vi.fn(async (bot: unknown) => ({ bot })))
vi.mock('@/lib/bot-hosts', async (importOriginal) => ({
  ...(await importOriginal<typeof BotHosts>()),
  callBotRpc
}))
vi.mock('@/lib/bot-host-refresh', () => ({ beginBotHostUpdate: () => async () => {} }))
vi.mock('@/lib/bot-catalog-snapshot', async (importOriginal) => ({
  ...(await importOriginal<typeof BotCatalogSnapshot>()),
  publishBots: () => {},
  readHostBots: () => []
}))
vi.mock('@/lib/bot-host-orca-account', () => ({
  useBotHostOrcaAccount: () => ({
    state: 'signed-in',
    email: 'jo@example.test',
    displayName: 'Jo',
    cloudProvider: host.provider
  }),
  useBotHostOnOwnAccount: () => true
}))
vi.mock('../connectors/bot-connector-entries', () => ({ useBotConnectorEntries: () => [] }))
vi.mock('../hosts/use-bot-host-label', () => ({ useBotHostLabel: () => 'Jo’s computer' }))
vi.mock('../connectors/orca-cloud-signed-out', () => ({ useOrcaCloudSignedOut: () => false }))
vi.mock('../sharing/use-shared-bot-request-answer', () => ({
  useSharedBotRequestAnswer: () => ({ answering: false, answer: async () => {} })
}))

const shares = BotSharesSchema.parse([
  { kind: 'github', shareId: 's-kai', githubLogin: 'kai-sample', addedAt: 1 }
])

function agent(): Bot {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the dialog reads only these fields.
  return {
    id: 'ivy',
    name: 'Ivy',
    hostId: 'local',
    avatar: null,
    shares,
    members: []
  } as unknown as Bot
}

async function open(): Promise<void> {
  await act(async () => {
    render(
      <ConfirmationDialogProvider>
        <TooltipProvider>
          <BotTeamShareDialogHost bot={agent()} onClose={vi.fn()} />
        </TooltipProvider>
      </ConfirmationDialogProvider>
    )
  })
}

const field = (): HTMLInputElement => screen.getByRole('combobox')

async function type(value: string): Promise<void> {
  await act(async () => {
    fireEvent.change(field(), { target: { value } })
  })
}

async function press(name: string): Promise<void> {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name }))
  })
}

beforeEach(() => {
  host.provider = 'blackfish'
  useAppStore.setState({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the bot settings are read.
    settings: {} as GlobalSettings
  })
})
afterEach(() => {
  cleanup()
  callBotRpc.mockClear()
})

describe('sharing by GitHub username on Blackfish Cloud', () => {
  it('offers the typed login, stages it and shares it with the host as githubLogins', async () => {
    await open()
    expect(field().getAttribute('placeholder')).toBe('Email or GitHub username')
    // A login already on the list is not offered again.
    expect(screen.getByText('@kai-sample')).toBeTruthy()
    expect(screen.getByText('Invited by GitHub username')).toBeTruthy()
    await type('@Kai-Sample')
    expect(screen.getByText('No match for @Kai-Sample')).toBeTruthy()
    await type('@Quinn-Sample')
    expect(screen.getByRole('option', { name: 'Share with GitHub user quinn-sample' })).toBeTruthy()
    await act(async () => {
      fireEvent.keyDown(field(), { key: 'Enter' })
    })
    await type('dee@example.test')
    await act(async () => {
      fireEvent.keyDown(field(), { key: 'Enter' })
    })
    expect(screen.getByRole('button', { name: 'Remove @quinn-sample' })).toBeTruthy()
    await press('Share')
    expect(screen.getByText('Give 2 people access to Ivy on your computer?')).toBeTruthy()
    expect(screen.getByText(/@quinn-sample/)).toBeTruthy()
    await press('Give access')
    expect(callBotRpc).toHaveBeenCalledTimes(1)
    const [, method, params] = callBotRpc.mock.calls[0] as unknown as [unknown, string, unknown]
    expect(method).toBe('bots.teamShares.add')
    expect(params).toEqual({
      botId: 'ivy',
      emails: ['dee@example.test'],
      githubLogins: ['quinn-sample']
    })
    expect(BotTeamSharesAdd.parse(params)).toEqual(params)
  })

  it('on Orca Cloud the field takes an email only, as upstream', async () => {
    host.provider = 'orca'
    await open()
    expect(field().getAttribute('placeholder')).toBe('Email or Orca account')
    await type('quinn-sample')
    expect(screen.getByText('No match for quinn-sample')).toBeTruthy()
    expect(screen.queryByRole('option')).toBeNull()
  })
})
