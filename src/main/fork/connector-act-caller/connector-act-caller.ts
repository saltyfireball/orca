// BAD-2051 (FORK.md "A bot acts in Telegram and Feishu or Lark only as itself"): upstream v1.4.318's
// `orca telegram` and `orca lark` verbs reach connector.act, whose local path (Telegram, Feishu or
// Lark, delivered by this host with no Orca Cloud) acts as the bot of the session id in the params.
// The rule of BAD-1971's connector.postOwner applies here too: an agent acts only as the bot whose
// chat the dispatcher verified; a paired computer's write waits for a person; while Pause all is
// engaged every write from a caller but the person's window or phone is refused.
import type { Bot } from '../../../shared/bot-types'
import type { ConnectorActionVerb } from '../../../shared/connector-action-contract'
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

/** Verbs that only read; every other verb sends, changes or removes something in the chat app. */
const READ_VERBS: ReadonlySet<ConnectorActionVerb> = new Set([
  'read',
  'find',
  'check',
  'places',
  'capabilities'
])

/** Returns when this caller may run `verb` as `bot` on a local chat app; throws the refusal otherwise. */
export async function forkConnectorActCaller(
  context: ConnectorActContext,
  bot: Bot,
  verb: ConnectorActionVerb,
  appName: string
): Promise<void> {
  if (isPersonCaller(context) && !context.plugin) {
    return
  }
  const writes = !READ_VERBS.has(verb)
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
