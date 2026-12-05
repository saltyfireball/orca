// Fleet view (BAD-1503, FORK.md): every bot on this computer and on each paired server that runs one,
// with the client that reaches the host it runs on. One read of `bots.roster` (as `orca bot list`).
import { hostname } from 'node:os'
import type { HandlerContext } from '../dispatch/dispatch'
import { RuntimeClient } from '../runtime/client'
import { callerChat } from '../automations/automation-caller-chat'
import type { BotRosterEntry, BotRosterServer } from '../../shared/bot-roster'

export const FLEET_CALL_TIMEOUT_MS = 20_000

export type FleetClient = Pick<RuntimeClient, 'call'> &
  Partial<Pick<RuntimeClient, 'environmentSelector'>>

/** A computer the fleet reads: this one (`server` null), or a paired server. */
export type FleetHost = { machine: string; server: BotRosterServer | null; client: FleetClient }

export type FleetRoster = {
  bots: BotRosterEntry[]
  /** Paired servers that did not answer the roster read. */
  unreachable: string[]
  hosts: FleetHost[]
  hostOf: (bot: BotRosterEntry) => FleetHost
}

/** This computer's short name, as the fleet names it beside paired servers. */
export function thisMachine(): string {
  return hostname().replace(/\.local$/i, '') || 'this computer'
}

/** The computer `client` reaches: the environment `--environment` named, else this one. Run from
 *  another host with --environment (as a bridge on a server does), the runtime's own bots live on
 *  that environment's computer, not on the one running the CLI. */
export function fleetLocalMachine(client: FleetClient): string {
  return client.environmentSelector?.trim() || thisMachine()
}

export type FleetServerClient = (server: BotRosterServer) => FleetClient

export function fleetServerClient(ctx: Pick<HandlerContext, 'client'>): FleetServerClient {
  const clients = new Map<string, FleetClient>()
  return (server) => {
    const known = clients.get(server.on)
    if (known) {
      return known
    }
    const made = new RuntimeClient(ctx.client.userDataPath, FLEET_CALL_TIMEOUT_MS, null, server.on)
    clients.set(server.on, made)
    return made
  }
}

export async function readFleetRoster(
  client: FleetClient,
  serverClient: FleetServerClient
): Promise<FleetRoster> {
  const { bots, unreachable } = (
    await client.call<{ bots: BotRosterEntry[]; unreachable?: { name: string }[] }>(
      'bots.roster',
      { ...callerChat(), allComputers: true },
      { timeoutMs: FLEET_CALL_TIMEOUT_MS }
    )
  ).result
  const local: FleetHost = { machine: fleetLocalMachine(client), server: null, client }
  const servers = new Map<string, FleetHost>()
  for (const bot of bots) {
    if (bot.server && !servers.has(bot.server.on)) {
      servers.set(bot.server.on, {
        machine: bot.server.name,
        server: bot.server,
        client: serverClient(bot.server)
      })
    }
  }
  return {
    bots,
    unreachable: (unreachable ?? []).map((server) => server.name),
    hosts: [local, ...servers.values()],
    hostOf: (bot) => (bot.server ? (servers.get(bot.server.on) ?? local) : local)
  }
}

/** One host's read that may fail (down, or a build without the method): null and its reason. */
export async function fleetRead<T>(
  read: () => Promise<T>
): Promise<{ value: T; error: null } | { value: null; error: string }> {
  try {
    return { value: await read(), error: null }
  } catch (error) {
    return { value: null, error: error instanceof Error ? error.message : String(error) }
  }
}
