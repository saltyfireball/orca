// @vitest-environment happy-dom
// Cloud errors follow the cloud provider (BAD-1909): with forkCloudProvider blackfish a bot setup's
// signed-out error (Slack, Discord, Linear, GitHub, Telegram), a refused share and Settings > Mobile's
// Relay sign-in panel name Blackfish; with orca they keep upstream's words. The copy is read through
// the upstream functions and components that show it, so undoing a hook fails here.
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import type { ForkCloudProvider } from '../../../../shared/fork/stably-cloud'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { BOT_SHARE_ERRORS } from '../../../../shared/bots/sharing/bot-share-errors'
import { useAppStore } from '../../store/index'
import { botSlackErrorMessage } from '../../components/bots/slack/bot-slack-copy'
import { botGitHubErrorMessage } from '../../components/bots/github/bot-github-copy'
import { botLinearErrorMessage } from '../../components/bots/linear/bot-linear-copy'
import { botDiscordErrorMessage } from '../../components/bots/discord/bot-discord-copy'
import { botShareErrorMessage } from '../../components/bots/sharing/bot-share-error-copy'
import { Dialog, DialogContent } from '../../components/ui/dialog'
import { TooltipProvider } from '../../components/ui/tooltip'
import { TelegramQrStep } from '../../components/bots/telegram/BotTelegramSetupSteps'
import { MobileRelaySignInPanel } from '../../components/mobile/pairing/MobileRelaySignInPanel'

const initial = useAppStore.getState()

function choose(provider: ForkCloudProvider): void {
  useAppStore.setState(initial, true)
  useAppStore.setState({ settings: { forkCloudProvider: provider } as unknown as GlobalSettings })
}

function connectorErrors(): string[] {
  return [
    botSlackErrorMessage('signed_out', null),
    botDiscordErrorMessage('signed_out', null),
    botLinearErrorMessage('signed_out', null),
    botGitHubErrorMessage('signed_out', null)
  ]
}

function telegramError(): string {
  render(
    <TooltipProvider>
      <Dialog open>
        <DialogContent>
          <TelegramQrStep
            botName="Sample bot"
            pairing={null}
            expired={false}
            error="signed_out"
            countdown={null}
            onRetry={() => {}}
            onUseToken={() => {}}
            onClose={() => {}}
          />
        </DialogContent>
      </Dialog>
    </TooltipProvider>
  )
  // The error line; upstream v1.4.315 adds an empty screen-reader status beside it.
  return screen
    .getAllByRole('status')
    .map((node) => node.textContent ?? '')
    .filter(Boolean)
    .join('')
}

function shareErrors(): string[] {
  return [
    BOT_SHARE_ERRORS.signIn,
    BOT_SHARE_ERRORS.reconnect,
    BOT_SHARE_ERRORS.unavailable,
    BOT_SHARE_ERRORS.avatarRefused,
    BOT_SHARE_ERRORS.unreachable
  ].map((code) => botShareErrorMessage(new Error(code)))
}

afterEach(() => {
  cleanup()
  useAppStore.setState(initial, true)
})

describe('bot setup signed-out errors', () => {
  it('ask to sign in to Blackfish with blackfish', () => {
    choose('blackfish')
    expect(connectorErrors()).toEqual([
      'Sign in to Blackfish to connect Slack.',
      'Sign in to Blackfish to connect Discord.',
      'Sign in to Blackfish to connect Linear.',
      'Sign in to Blackfish to connect GitHub.'
    ])
    const telegram = telegramError()
    expect(telegram).toContain('Sign in to Blackfish to connect Telegram.')
    expect(telegram).not.toContain('Orca')
  })

  it("keep upstream's words with orca", () => {
    choose('orca')
    expect(connectorErrors()).toEqual([
      'Sign in to Orca Cloud to connect Slack.',
      'Sign in to Orca Cloud to connect Discord.',
      'Sign in to Orca Cloud to connect Linear.',
      'Sign in to Orca Cloud to connect GitHub.'
    ])
    expect(telegramError()).toContain('Sign in to Orca Cloud to connect Telegram.')
  })
})

describe('share errors', () => {
  it('name Blackfish with blackfish, and sign-in never asks for the old account again', () => {
    choose('blackfish')
    expect(shareErrors()).toEqual([
      'Sign in to Blackfish to share.',
      'Sign in to Blackfish to share.',
      "Blackfish Cloud doesn't accept bot shares yet.",
      "Blackfish Cloud refused the bot's picture. Pick another picture, then try again.",
      "Couldn't reach Blackfish Cloud. Check your connection and try again."
    ])
  })

  it("keep upstream's words with orca", () => {
    choose('orca')
    expect(shareErrors()).toEqual([
      'Sign in to Orca to share.',
      'Sign in to Orca again to share.',
      "Orca Cloud doesn't accept bot shares yet.",
      "Orca Cloud refused the bot's picture. Pick another picture, then try again.",
      "Couldn't reach Orca Cloud. Check your connection and try again."
    ])
  })
})

describe("Settings > Mobile's Relay sign-in panel", () => {
  it('names Blackfish and Blackfish Relay with blackfish, for a first sign-in and a reconnect', () => {
    choose('blackfish')
    for (const reconnectRequired of [false, true]) {
      render(<MobileRelaySignInPanel reconnectRequired={reconnectRequired} />)
      const panel = screen.getByTestId('anywhere-sign-in-panel')
      expect(panel.textContent).toContain(
        'Signs this desktop in to Blackfish with GitHub and routes the phone through Blackfish Relay.'
      )
      // BAD-1956: the button names the cloud, and Orca Cloud is one click away.
      expect(screen.getByRole('button', { name: 'Sign in to Blackfish Cloud' })).toBeTruthy()
      expect(screen.getByRole('button', { name: 'Use Orca Cloud instead' })).toBeTruthy()
      cleanup()
    }
  })

  it("keeps upstream's words with orca", () => {
    choose('orca')
    render(<MobileRelaySignInPanel reconnectRequired={false} />)
    expect(screen.getByTestId('anywhere-sign-in-panel').textContent).toContain(
      'Signs this desktop in to Orca and routes the phone through Orca’s servers.'
    )
    // BAD-1956: the button names Orca Cloud; with no Blackfish domain there is no other cloud to offer.
    expect(screen.getByRole('button').textContent).toBe('Sign in to Orca Cloud')
    cleanup()
    render(<MobileRelaySignInPanel reconnectRequired />)
    expect(screen.getByRole('button').textContent).toBe('Sign in to Orca Cloud')
  })
})
