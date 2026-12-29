// BAD-2051 and BAD-2075 (FORK.md "A bot acts in a connected app only as itself"): `orca slack`,
// `orca telegram`, `orca lark` and `orca bot reply` with a file, card, buttons or a reaction reach
// connector.act, which acts as the bot of the session id in the params, here (Telegram, Feishu or
// Lark) or through the cloud (Slack, Linear, GitHub, Discord). BAD-2084: connector.reply, the plain
// text reply, names its chat the same way and follows the same rule, but goes on under Pause all.
// The rule of BAD-1971's connector.postOwner applies here too: an agent acts only as the bot whose
// chat the dispatcher verified; a paired computer's write waits for a person; while Pause all is
// engaged every write from a caller but the person's window or phone is refused.
import { chatPaneKeySessionId } from '../../../shared/agent-session/view/chat-pane-address'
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
import { botOfHomeWorkspace } from '../../../shared/bots/workspaces/bot-homes'
import { botOfSession } from '../../bots/chats/bot-session-tabs'
import { sessionCallerOf } from '../../runtime/orchestration/addressing/orchestration-caller-identity'
import type { RpcContext } from '../../runtime/rpc/core'
import { ConnectorActError } from '../../runtime/rpc/methods/connectors/connector-act-error'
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
  appName: string,
  sessionId: string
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
  await requireOwnBot(
    context,
    context.runtime.parts.bots.records,
    bot,
    writes ? verb : null,
    appName
  )
  requireOwnChatOnBackgroundRun(context, sessionId, appName)
}

/** BAD-1132, BAD-2099: a look-around or tidy-up run naming another chat would act under that chat's
 *  rules. Any other chat of the bot acts as before, for no one (`turnFor` none). */
function requireOwnChatOnBackgroundRun(
  context: ConnectorActContext,
  sessionId: string | null,
  appName: string
): void {
  const verified = sessionCallerOf(context.orchestrationCaller)?.sessionId
  if (!verified || verified === sessionId) {
    return
  }
  const { lookAround } = context.runtime.parts.bots
  if (lookAround.botOfLook(verified) || lookAround.botOfTidyUp(verified)) {
    throw new ConnectorActError(
      'connector_refused',
      `Refused: an agent acts in ${appName} only from its own chat during a look-around or tidy-up run. This chat is ${verified}, not ${sessionId ?? 'the one named'}. Nothing was sent.`
    )
  }
}

/** Refuses a plain text reply into the chat of a bot this caller is not, and one a look-around or
 *  tidy-up run sends through another chat (`paneKey`); a chat in no bot's home is not this rule's.
 *  Pause all does not stop a running turn's own reply. Answers at once (no promise) where nothing
 *  is asked, so a bot's own reply still takes its place before its turn can end. */
export function forkConnectorReplyCaller(
  context: ConnectorActContext,
  bots: readonly Bot[],
  target: { worktreeId: string; key: { source: ConnectorSource } },
  paneKey: string
): Promise<void> | undefined {
  const bot = botOfHomeWorkspace(bots, target.worktreeId)
  if (!bot || (isPersonCaller(context) && !context.plugin)) {
    return undefined
  }
  const appName = CONNECTOR_SOURCE_NAMES[target.key.source]
  requireOwnChatOnBackgroundRun(context, chatPaneKeySessionId(paneKey), appName)
  return requireOwnBot(context, { list: () => [...bots] }, bot, 'reply', appName)
}

/** A paired computer's write (`write` names it) waits for a person; an agent here must be `bot`'s. */
function requireOwnBot(
  context: ConnectorActContext,
  bots: Parameters<typeof botOfSession>[0],
  bot: Bot,
  write: ConnectorActionVerb | null,
  appName: string
): Promise<void> | undefined {
  if (context.caller?.kind === 'paired-device' || context.pairedDeviceId !== undefined) {
    return write ? requirePersonForPaired(context, bot, write, appName) : undefined
  }
  const session = sessionCallerOf(context.orchestrationCaller)?.sessionId
  const own = session ? botOfSession(bots, session) : null
  if (own?.id === bot.id) {
    return undefined
  }
  const refusal = new ConnectorActError(
    'connector_refused',
    own
      ? `Refused: an agent acts in ${appName} only as its own bot. This chat is bot ${own.name}'s, not bot ${bot.name}'s. Nothing was sent.`
      : `Refused: an agent acts in ${appName} only as its own bot, from that bot's chat. This caller is no chat of bot ${bot.name}. Nothing was sent.`
  )
  if (session || context.plugin) {
    throw refusal
  }
  // No verified chat: a person's own terminal goes, an agent found by its process tree does not.
  return context.caller?.kind === 'local-cli' ? refuseAgentProcess(context, refusal) : undefined
}

async function requirePersonForPaired(
  context: ConnectorActContext,
  bot: Bot,
  write: ConnectorActionVerb,
  appName: string
): Promise<void> {
  await forkRequirePairingPerson(
    context,
    'bot-chat-act',
    { transportAgent: `the orca CLI on a paired computer, acting in ${appName}` },
    `${appName} ${write} as bot ${bot.name} (${bot.id}).`
  )
}

async function refuseAgentProcess(context: ConnectorActContext, refusal: Error): Promise<void> {
  if (await forkSocketCallerAgent(context)) {
    throw refusal
  }
}
