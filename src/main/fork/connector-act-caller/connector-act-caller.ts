// BAD-2051 and BAD-2075 (FORK.md "A bot acts in a connected app only as itself"): `orca slack`,
// `orca telegram`, `orca lark` and `orca bot reply` with a file, card, buttons or a reaction reach
// connector.act, which acts as the bot of the session id in the params, here (Telegram, Feishu or
// Lark) or through the cloud (Slack, Linear, GitHub, Discord).
// The rule of BAD-1971's connector.postOwner applies here too: an agent acts only as the bot whose
// chat the dispatcher verified; a paired computer's write waits for a person; while Pause all is
// engaged every write from a caller but the person's window or phone is refused.
import type { Bot } from '../../../shared/bot-types'
import type {
  ConnectorActionArgs,
  ConnectorActionVerb
} from '../../../shared/connector-action-contract'
import { explicitRefSourceOf, refSourceOf } from '../../../shared/connectors/chat-app-registry'
import {
  CONNECTOR_SOURCE_NAMES,
  type ConnectorSource
} from '../../../shared/connectors/external-conversation-link'
import { botOfSession } from '../../bots/bot-session-tabs'
import { sessionCallerOf } from '../../runtime/orchestration/addressing/orchestration-caller-identity'
import type { RpcContext } from '../../runtime/rpc/core'
import { ConnectorActError } from '../../runtime/rpc/methods/connector-act-error'
import { isPersonCaller } from '../../runtime/rpc/methods/orchestration/access/worker-approval-access'
import { forkPauseAllRefusal } from '../pause-all/pause-all-state'
import {
  forkRequirePairingPerson,
  forkSocketCallerAgent,
  type GateContext
} from '../pairing-person/pairing-person-gate'

type ConnectorActContext = GateContext & Pick<RpcContext, 'pairedDeviceId'>

const READ_VERBS: ReadonlySet<ConnectorActionVerb> = new Set([
  'read',
  'find',
  'places',
  'capabilities'
])

/** Whether the call only reads; anything else sends, changes or removes something in the app. */
function onlyReads(verb: ConnectorActionVerb, args: ConnectorActionArgs): boolean {
  if (verb === 'check') {
    return args.join !== true
  }
  if (verb === 'scheduled') {
    return args.cancel === undefined
  }
  return READ_VERBS.has(verb)
}

/** The app a call goes to, by name; a call that names none says so. */
export function forkConnectorAppName(call: {
  source: ConnectorSource | undefined
  ref: string | undefined
  args: ConnectorActionArgs
  conversation: { source: ConnectorSource } | null
}): string {
  const source =
    call.source ??
    (call.ref ? refSourceOf(call.ref) : null) ??
    (call.args.workspace ? explicitRefSourceOf(call.args.workspace) : null) ??
    call.conversation?.source
  return source ? CONNECTOR_SOURCE_NAMES[source] : 'a connected app'
}

/** Returns when this caller may run `verb` as `bot` in a connected app; throws the refusal otherwise. */
export async function forkConnectorActCaller(
  context: ConnectorActContext,
  bot: Bot,
  verb: ConnectorActionVerb,
  args: ConnectorActionArgs,
  appName: string
): Promise<void> {
  if (isPersonCaller(context) && !context.plugin) {
    return
  }
  const writes = !onlyReads(verb, args)
  if (writes) {
    const paused = forkPauseAllRefusal()
    if (paused) {
      throw new ConnectorActError(
        'connector_refused',
        `${paused} Nothing was sent to ${appName} as bot ${bot.name}.`
      )
    }
  }
  if (context.caller?.kind === 'paired-device' || context.pairedDeviceId !== undefined) {
    if (writes) {
      await forkRequirePairingPerson(
        context,
        'bot-chat-act',
        { transportAgent: `the orca CLI on a paired computer, acting in ${appName}` },
        `${appName} ${verb} as bot ${bot.name} (${bot.id}).`
      )
    }
    return
  }
  const session = sessionCallerOf(context.orchestrationCaller)?.sessionId
  const own = session ? botOfSession(context.runtime.bots, session) : null
  if (own?.id === bot.id) {
    return
  }
  // No verified chat: a person's own terminal goes, an agent found by its process tree does not.
  if (!session && !context.plugin && !(await forkSocketCallerAgent(context))) {
    return
  }
  throw new ConnectorActError(
    'connector_refused',
    own
      ? `Refused: an agent acts in ${appName} only as its own bot. This chat is bot ${own.name}'s, not bot ${bot.name}'s. Nothing was sent.`
      : `Refused: an agent acts in ${appName} only as its own bot, from that bot's chat. This caller is no chat of bot ${bot.name}. Nothing was sent.`
  )
}
