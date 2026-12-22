// Fork hooks for automations.ts, the `orca automations` handlers. That upstream file sits at
// max-lines, so its fork lines are one call each (BAD-1640), and the bot automation helpers and
// `callerChat` it imports come through here:
// - the owner token (BAD-1092 rooms, FORK.md "Owner token") rides on a create and an edit, and
//   since BAD-1858 on a remove, a Run now and a cancel;
// - `--runs-in room:<roomId>` names the bot's member session there on an edit (BAD-1092);
// - the project launch flags (model, effort, MCP profile) are checked on each host that writes.
import type { Automation } from '../../shared/automations/automation-definition'
import type { HandlerContext } from '../dispatch/dispatch'
import { getOptionalStringFlag } from '../arguments/flags'
import {
  createBotAutomation,
  editedBotTarget,
  getBotTargetFlags as upstreamBotTargetFlags
} from '../automations/automation-bot-create'
import { callerChat } from '../automations/automation-caller-chat'
import type { forkProjectLaunch } from '../automations/automation-project-launch-flags'
import type { ForkRepoAutomationCreateHooks } from '../automations/automation-destination'
import { forkAutomationOwnerTokenParam } from './automation-owner-token'
import { forkRoomRunsInChat } from './bot-room-lookup'
import { refuseForkBusyChatOnBot } from './automation-busy-chat-flag'
import {
  forkChatWaitTarget,
  forkCreateChatWait,
  type ForkChatWaitTarget
} from './automation-chat-wait'

export {
  editNeedsBot,
  getBotAgentSetupEdit,
  getBotTargetEditFlags
} from '../automations/automation-bot-create'
export { forkProjectLaunch } from '../automations/automation-project-launch-flags'
export { callerChat, forkAutomationOwnerTokenParam }

type Flags = HandlerContext['flags']
type BotCreate = Parameters<typeof createBotAutomation>
type Edit = Parameters<typeof editedBotTarget>
type Tail<T extends unknown[]> = T extends [unknown, ...infer R] ? R : never

/** Upstream's bot target, or BAD-1861's chat wait (--once with no --bot). */
export async function getBotTargetFlags(
  ...args: Parameters<typeof upstreamBotTargetFlags>
): Promise<Awaited<ReturnType<typeof upstreamBotTargetFlags>> | ForkChatWaitTarget> {
  return forkChatWaitTarget(args[0], args[4]) ?? upstreamBotTargetFlags(...args)
}

/** Upstream's bot automation create, with the owner token when `--owner-token` is given; a chat's
 *  wait (BAD-1861) goes to `fork.chatWaits.create`. */
export async function forkCreateBotAutomation(
  cwd: string,
  ...[client, flags, bot, schedule, on, once]: [
    BotCreate[0],
    BotCreate[1],
    BotCreate[2] | ForkChatWaitTarget,
    ...Tail<Tail<Tail<BotCreate>>>
  ]
): ReturnType<typeof createBotAutomation> {
  if ('forkChatWait' in bot) {
    return forkCreateChatWait(client, flags, once ?? {})
  }
  // BAD-1826: a bot's automation runs through its bot's own chats.
  refuseForkBusyChatOnBot(flags)
  const owner = await forkAutomationOwnerTokenParam(flags, cwd)
  return createBotAutomation(client, flags, bot, schedule, on, once, owner)
}

/** The hooks upstream's createRepoAutomation runs: the launch flags' check on each host that
 *  writes, the caller chat and owner token, and the MCP profile's check after the create. */
export function forkRepoCreateHooks(
  flags: Flags,
  cwd: string,
  launch: ReturnType<typeof forkProjectLaunch>
): ForkRepoAutomationCreateHooks {
  return {
    assertSupported: (writer) => launch.assertSupported(writer),
    caller: (local) => forkCreateCaller(local, flags, cwd),
    assertCreated: (writer, automation) => launch.assertCreated(writer, automation)
  }
}

/** The create's caller chat (upstream: a local write only), then the owner token. */
export async function forkCreateCaller(
  local: boolean,
  flags: Flags,
  cwd: string
): Promise<{ callerSessionId?: string; ownerToken?: string }> {
  return { ...(local ? callerChat() : {}), ...(await forkAutomationOwnerTokenParam(flags, cwd)) }
}

/** BAD-1858: a remove's, Run now's or cancel's caller chat, then the owner token. */
export async function forkChangeCaller(
  flags: Flags,
  cwd: string
): Promise<{ callerSessionId?: string; ownerToken?: string }> {
  return { ...callerChat(), ...(await forkAutomationOwnerTokenParam(flags, cwd)) }
}

/** Upstream's edited bot target, with a `room:` runs-in's member session, and no agent setup
 *  edit for a project automation. */
export async function forkEditedBotTarget(
  client: HandlerContext['client'],
  flags: Flags,
  current: Pick<Automation, 'bot'>,
  edits: Edit[1],
  agentEdit: Edit[2],
  liveBot: Edit[3]
): Promise<ReturnType<typeof editedBotTarget>> {
  const roomChat = current.bot
    ? await forkRoomRunsInChat(client, getOptionalStringFlag(flags, 'runs-in'), {
        id: current.bot.botId
      })
    : {}
  return editedBotTarget(
    current,
    { ...edits, ...roomChat },
    current.bot ? agentEdit : undefined,
    liveBot
  )
}
