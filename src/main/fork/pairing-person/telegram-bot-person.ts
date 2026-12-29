// BAD-1734 (FORK.md "Owner-only actions"): upstream's bots.telegram methods bind a Telegram bot to
// an Orca bot (a pasted token, a pairing), drop one, or read its people and diagnostics. No orca
// command calls them (the app's Telegram setup does, over IPC or a paired window's pairing), so the
// orca CLI calling one is an agent speaking the RPC by hand: it waits for a person in the app, and a
// host with no window refuses. The question names the bot, never the pasted token.
import { forkRefuseTeammateSetup } from '../teammate-chat-app-setup/teammate-chat-app-setup'
import { forkHoldByHandMethods, type ByHandHold } from './rpc-by-hand-person'

type TelegramParams = {
  botId?: unknown
  telegramBotId?: unknown
  replaceTelegramBotId?: unknown
  pairingId?: unknown
}

const field = (value: unknown): string | null =>
  typeof value === 'string' || typeof value === 'number' ? String(value).slice(0, 80) : null

function named(params: unknown): string {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: each field is read as unknown.
  const p = (params ?? {}) as TelegramParams
  const parts = [
    field(p.botId) && `Orca bot ${field(p.botId)}`,
    field(p.telegramBotId) && `Telegram bot ${field(p.telegramBotId)}`,
    field(p.replaceTelegramBotId) && `replacing Telegram bot ${field(p.replaceTelegramBotId)}`,
    field(p.pairingId) && `pairing ${field(p.pairingId)}`
  ].filter(Boolean)
  return parts.length > 0 ? ` (${parts.join(', ')})` : ''
}

/** What each method does, in the question; every bots.telegram method is held. */
export const FORK_TELEGRAM_BOT_METHODS: Readonly<Record<string, string>> = {
  'bots.telegram.state': 'Read the Telegram state of every bot',
  'bots.telegram.startPairing': 'Start pairing a Telegram bot with an Orca bot',
  'bots.telegram.pollPairing': 'Finish a Telegram pairing (connects the bot)',
  'bots.telegram.cancelPairing': 'Cancel a Telegram pairing',
  'bots.telegram.clearWebhookAndConnect': "Clear a Telegram bot's webhook and connect it",
  'bots.telegram.connectToken': 'Connect a Telegram bot to an Orca bot with a pasted token',
  'bots.telegram.claimState': "Read a Telegram bot's claim state",
  'bots.telegram.checkPrivacy': "Check a Telegram bot's privacy mode",
  'bots.telegram.retry': "Restart a Telegram bot's poller",
  'bots.telegram.people': "List a Telegram bot's people",
  'bots.telegram.disconnect': 'Disconnect a Telegram bot from an Orca bot',
  'bots.telegram.exportDiagnostics': "Export a Telegram bot's diagnostics"
}

const HOLDS: Readonly<Record<string, ByHandHold>> = Object.fromEntries(
  Object.entries(FORK_TELEGRAM_BOT_METHODS).map(([name, what]) => [
    name,
    { action: 'telegram-bot', detail: (params: unknown) => `${what}${named(params)}.` }
  ])
)

/** Hook in bots-telegram.ts: every method asks a person first when the orca CLI calls it. */
export function forkHoldTelegramBotMethods<M extends readonly object[]>(methods: M): M[number][] {
  return forkRefuseTeammateSetup(forkHoldByHandMethods(methods, 'bots.telegram', HOLDS))
}
