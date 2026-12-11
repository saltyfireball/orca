// BAD-1742 (FORK.md "Owner-only actions"): upstream's bots.discord methods install Orca's Discord
// app, join or leave a Discord server, set the Orca bot that answers there, unlink a Discord user,
// or read its servers and people. No orca command calls them (the app's Discord setup does, over IPC
// or a paired window's pairing), so the orca CLI calling one is an agent speaking the RPC by hand: it
// waits for a person in the app, and a host with no window refuses. As for bots.telegram (BAD-1734).
import { forkHoldByHandMethods, type ByHandHold } from './rpc-by-hand-person'

type DiscordParams = {
  botId?: unknown
  guildId?: unknown
  userId?: unknown
}

const field = (value: unknown): string | null =>
  typeof value === 'string' || typeof value === 'number' ? String(value).slice(0, 80) : null

function named(params: unknown): string {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: each field is read as unknown.
  const p = (params ?? {}) as DiscordParams
  const parts = [
    p.botId === null ? 'no Orca bot' : field(p.botId) && `Orca bot ${field(p.botId)}`,
    field(p.guildId) && `Discord server ${field(p.guildId)}`,
    field(p.userId) && `Discord user ${field(p.userId)}`
  ].filter(Boolean)
  return parts.length > 0 ? ` (${parts.join(', ')})` : ''
}

/** What each method does, in the question; every bots.discord method is held. */
export const FORK_DISCORD_BOT_METHODS: Readonly<Record<string, string>> = {
  'bots.discord.state': 'Read the Discord state of every bot',
  'bots.discord.install': "Start installing Orca's Discord app",
  'bots.discord.guilds': 'List the Discord servers Orca can join',
  'bots.discord.join': 'Connect Orca to a Discord server',
  'bots.discord.people': "List a Discord server's people",
  'bots.discord.setDefaultBot': 'Set the default Orca bot for Discord',
  'bots.discord.disconnect': 'Disconnect Orca from a Discord server',
  'bots.discord.unlink': 'Unlink a Discord user from Orca'
}

const HOLDS: Readonly<Record<string, ByHandHold>> = Object.fromEntries(
  Object.entries(FORK_DISCORD_BOT_METHODS).map(([name, what]) => [
    name,
    { action: 'discord-bot', detail: (params: unknown) => `${what}${named(params)}.` }
  ])
)

/** Hook in bots-discord.ts: every method asks a person first when the orca CLI calls it. */
export function forkHoldDiscordBotMethods<M extends readonly object[]>(methods: M): M[number][] {
  return forkHoldByHandMethods(methods, 'bots.discord', HOLDS)
}
