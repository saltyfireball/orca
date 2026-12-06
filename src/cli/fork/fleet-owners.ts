// Fleet view (BAD-1503, FORK.md): `orca fleet owners`, who owns what. The owner's card map (Settings >
// Blackfish, the one `orca card route` reads), each bot's claimed repos from the host that runs it, and
// each bot's purpose. A card key is routed by `card route` itself, without a hand-off. A bot's repos are
// the claims of the host it runs on only, so two bots of one name on two computers keep their own, and
// the answer names the computer the bot lives on. A bot owns what the owner's map routes to it and the
// repos its purpose says it owns (BAD-1505); repos it only links skills from or its SOUL.md names are
// listed apart as `linked` and never answer "who owns".
import {
  isCardKey,
  readForkCardAskOwner,
  readForkCardDefaultBot,
  readForkCardNoProjectBot,
  readForkCardRoutes
} from '../../shared/fork/card-routing'
import { botAddressArgument, botSendTarget, type BotRosterEntry } from '../../shared/bot-roster'
import type { ForkSettingsGetResult } from '../../shared/fork/settings-wire'
import { hostClaims } from './card-route-lookups'
import type { CardRouteOutcome } from './card-route'
import {
  FLEET_CALL_TIMEOUT_MS,
  readFleetRoster,
  type FleetClient,
  type FleetServerClient
} from './fleet-hosts'

export type FleetOwnerBot = {
  name: string
  machine: string
  /** What `--on` takes for a bot on a paired server; null here. */
  on: string | null
  paused: boolean
  purpose: string | null
  /** The repos it owns: those its purpose says it owns (every claimed repo from an older host). */
  repos: string[]
  /** Repos it only links skills from or its SOUL.md names otherwise; not an owner's answer. */
  linked: string[]
  /** The Linear projects or teams the owner's map gives it. */
  routes: string[]
  /** What mails it: `--to bot:<name>`, after `--on <server>` for a server's bot. */
  send: string
}

export type FleetOwnerMatch = {
  query: string
  /** Null when nothing names one. */
  bot: string | null
  /** The computer the bot lives on, and what `--on` takes for it (null: the computer read). */
  machine: string | null
  on: string | null
  via: 'card' | 'route' | 'repo' | 'bot' | 'default' | null
  /** For a card key: `card route`'s own answer, or why the card could not be read. */
  card?: CardRouteOutcome
  error?: string
}

export type FleetOwnersResult = {
  bots: FleetOwnerBot[]
  routes: { from: string; bot: string }[]
  defaults: { bot: string | null; noProject: string | null; askOwner: boolean }
  match?: FleetOwnerMatch
  unreachable: string[]
}

export type FleetOwnersCalls = {
  client: FleetClient
  serverClient: FleetServerClient
  /** `card route <KEY>` without --hand-off. */
  routeCard: (key: string) => Promise<CardRouteOutcome>
}

const routeBot = (outcome: CardRouteOutcome): string | null =>
  'bot' in outcome && typeof outcome.bot === 'string' ? outcome.bot : null

/** The first bot `test` picks, a running one before a paused one of the same name. */
function pick(
  bots: readonly FleetOwnerBot[],
  test: (bot: FleetOwnerBot) => boolean
): FleetOwnerBot | undefined {
  return bots.find((bot) => test(bot) && !bot.paused) ?? bots.find(test)
}

function matched(
  query: string,
  name: string | null,
  via: FleetOwnerMatch['via'],
  bots: readonly FleetOwnerBot[],
  found?: FleetOwnerBot
): FleetOwnerMatch {
  const lower = name?.toLowerCase()
  const bot = found ?? (lower ? pick(bots, (b) => b.name.toLowerCase() === lower) : undefined)
  return { query, bot: name, machine: bot?.machine ?? null, on: bot?.on ?? null, via }
}

function matchOf(
  query: string,
  bots: readonly FleetOwnerBot[],
  defaults: FleetOwnersResult['defaults']
): FleetOwnerMatch {
  const key = query.trim().toLowerCase()
  const route = pick(bots, (bot) => bot.routes.some((from) => from.toLowerCase() === key))
  if (route) {
    return matched(query, route.name, 'route', bots, route)
  }
  const repo = pick(bots, (bot) => bot.repos.some((name) => name.toLowerCase() === key))
  if (repo) {
    return matched(query, repo.name, 'repo', bots, repo)
  }
  const named = pick(bots, (bot) => bot.name.toLowerCase() === key)
  if (named) {
    return matched(query, named.name, 'bot', bots, named)
  }
  return defaults.bot && !defaults.askOwner
    ? matched(query, defaults.bot, 'default', bots)
    : matched(query, null, null, bots)
}

export async function readFleetOwners(
  calls: FleetOwnersCalls,
  query?: string
): Promise<FleetOwnersResult> {
  const [roster, settings] = await Promise.all([
    readFleetRoster(calls.client, calls.serverClient),
    calls.client
      .call<ForkSettingsGetResult>('fork.settings.get', {}, { timeoutMs: FLEET_CALL_TIMEOUT_MS })
      .then((response) => response.result.values)
      .catch(() => ({}))
  ])
  // Each host's own bots' claims, so a bot of the same name elsewhere does not take them.
  const claims = new Map(
    await Promise.all(
      roster.hosts.map(async (host) => [host, await hostClaims(host.client)] as const)
    )
  )
  const map = readForkCardRoutes(settings)
  const routes = [...map].map(([from, bot]) => ({ from, bot }))
  const defaults = {
    bot: readForkCardDefaultBot(settings),
    noProject: readForkCardNoProjectBot(settings),
    askOwner: readForkCardAskOwner(settings)
  }
  const bots = roster.bots.map((bot: BotRosterEntry): FleetOwnerBot => {
    const lower = bot.name.toLowerCase()
    const host = roster.hostOf(bot)
    const own = (claims.get(host) ?? []).filter((claim) => claim.name.toLowerCase() === lower)
    const repos = new Set(own.flatMap((claim) => claim.owns ?? claim.repos))
    return {
      name: bot.name,
      machine: host.machine,
      on: bot.server?.on ?? null,
      paused: bot.paused,
      purpose: bot.specialty,
      repos: [...repos].sort(),
      linked: [
        ...new Set(own.flatMap((claim) => claim.repos).filter((name) => !repos.has(name)))
      ].sort(),
      routes: routes.filter((route) => route.bot.toLowerCase() === lower).map((r) => r.from),
      send: botSendTarget(botAddressArgument(bot.name), bot.server)
    }
  })
  const result: FleetOwnersResult = { bots, routes, defaults, unreachable: roster.unreachable }
  if (!query?.trim()) {
    return result
  }
  if (isCardKey(query.trim())) {
    const key = query.trim().toUpperCase()
    const routed = await calls.routeCard(key).then(
      (card): FleetOwnerMatch => ({ ...matched(query, routeBot(card), 'card', bots), card }),
      (error: unknown): FleetOwnerMatch => ({
        ...matched(query, null, 'card', bots),
        error: error instanceof Error ? error.message : String(error)
      })
    )
    return { ...result, match: routed }
  }
  return { ...result, match: matchOf(query, bots, defaults) }
}

export function formatFleetOwners(result: FleetOwnersResult): string {
  const lines = result.bots.map((bot) =>
    [
      `${bot.name} (${bot.machine}${bot.paused ? ', paused' : ''})${bot.purpose ? `: ${bot.purpose}` : ''}`,
      ...(bot.routes.length ? [`  projects: ${bot.routes.join(', ')}`] : []),
      ...(bot.repos.length ? [`  repos: ${bot.repos.join(', ')}`] : []),
      ...(bot.linked.length ? [`  linked: ${bot.linked.join(', ')}`] : []),
      `  send: orca orchestration send ${bot.send}`
    ].join('\n')
  )
  const { defaults } = result
  const tail = [
    `Cards nothing maps: ${defaults.askOwner ? 'asked of the owner' : (defaults.bot ?? 'the bot that runs the route')}${defaults.noProject ? `; no project: ${defaults.noProject}` : ''}.`,
    ...result.unreachable.map((server) => `${server} did not answer; its bots are not listed.`)
  ]
  const match = result.match
  const head = match
    ? [
        match.bot
          ? `${match.query}: ${match.bot}${match.machine ? ` on ${match.machine}` : ''}${match.via && match.via !== 'card' ? ` (by ${match.via})` : ''}`
          : match.error
            ? `${match.query}: could not route the card: ${match.error}`
            : `${match.query}: no bot owns it.`
      ]
    : []
  return [...head, ...(lines.length ? lines : ['No bots.']), ...tail].join('\n\n')
}
