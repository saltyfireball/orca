// BAD-1315 (FORK.md "Worker archive"): the bot `worker-cleanup --bot` names, read from the roster
// `orca bot list` prints. On a server that is its own bots and the bots of the computers paired to
// it, so a worker there can clean up the workspaces its paired computer's bot started.
import type { BotRosterClient, BotRosterEntry } from '../../shared/bot-roster'
import type { HandlerContext } from '../dispatch/dispatch'
import { RuntimeClientError } from '../runtime/connection/types'

type Roster = { bots: BotRosterEntry[]; clients?: BotRosterClient[] }

/** What the host's cleanup matches for `selector` (id or name, any case): the selector for a bot
 *  of this host, the bot's name for a paired computer's (this host records those by name). Fails
 *  with the bots' names when it names none (BAD-1077). */
export async function resolveWorkerCleanupBot(
  client: HandlerContext['client'],
  selector: string
): Promise<string> {
  const { result } = await client.call<Roster>('bots.roster', {
    allComputers: true,
    withoutChats: true
  })
  const key = selector.trim().toLowerCase()
  const matches = (bot: { id: string; name: string }) =>
    bot.id === selector.trim() || bot.name.toLowerCase() === key
  // A paired server's bots are in the roster too; their workspaces are cleaned with --environment.
  const own = result.bots.filter((bot) => bot.server === undefined)
  if (own.some(matches)) {
    return selector
  }
  const paired = (result.clients ?? []).flatMap((entry) => entry.bots)
  const found = paired.find(matches)
  if (found) {
    return found.name
  }
  const names = [...new Set([...own, ...paired].map((bot) => bot.name))]
  throw new RuntimeClientError(
    'invalid_argument',
    `No bot named "${selector}". Bots: ${names.length > 0 ? names.join(', ') : '(none)'}${pairedComputersNote(result.clients ?? [])}`
  )
}

// A paired computer names to its server only the bots a person there lets this server ask without a
// card (pairedServerPullParams), so a bot missing from the roster may be one it keeps unlisted.
function pairedComputersNote(clients: readonly BotRosterClient[]): string {
  const notes = clients.flatMap((entry) =>
    entry.bots.length === 0
      ? [
          `${JSON.stringify(entry.name)} (paired computer) is connected and lists none of its bots here.`
        ]
      : entry.moreBots
        ? [
            `${JSON.stringify(entry.name)} (paired computer) lets this computer ask more bots than it names.`
          ]
        : []
  )
  if (notes.length === 0) {
    return ''
  }
  return (
    `. ${notes.join(' ')} A paired computer lists only its bots that may take asks from here: on` +
    " that computer, add this one under the bot's Who can ask > Paired servers (or answer an ask's" +
    ' card with Always allow), and keep the bot unpaused.'
  )
}
