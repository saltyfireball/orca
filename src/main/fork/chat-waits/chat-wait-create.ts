// BAD-1861 (FORK.md "An ordinary chat sets a saved wait"): `fork.chatWaits.create` saves a one-time
// wait for the calling chat: a project automation in that chat's workspace, on its agent, that runs
// once at its time in that chat (`forkWakeChat`). The chat is the session the dispatcher verified,
// never a param; the maker is that chat, so the maker rule gives it to that chat alone.
import type { Automation } from '../../../shared/automations/automation-definition'
import { EVENT_ONLY_SCHEDULE } from '../../../shared/automation-event-triggers'
import type { ForkChatWaitCreate } from '../../../shared/fork/chat-waits'
import { isTuiAgent } from '../../../shared/agent-launch/catalog/tui-agent-config'
import { InvalidArgumentError, type RpcContext } from '../../runtime/rpc/core'
import { sessionCallerOf } from '../../runtime/orchestration/addressing/orchestration-caller-identity'
import { readAgentSessionRecordStore } from '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { createCanonicalOrcaSessionResolver } from '../../runtime/orchestration/addressing/session-lineage/canonical-orca-session-id'
import { botOfSession } from '../../bots/chats/bot-session-tabs'
import { recordAutomationSavedCard } from '../../runtime/automation-saved-card'
import { forkAutomationMakerOfCaller } from '../automation-maker/automation-maker-caller'
import { forkRequireAutomationRemakeRight } from '../automation-maker/automation-change-caller'
import { runAsForkAutomationMaker } from '../automation-maker/automation-maker-scope'
import type { OwnerTokenStore } from '../owner-token/owner-token-store'
import { runAsForkChatWaitCreate } from './chat-wait-scope'

const NO_CHAT =
  "--once without --bot wakes the chat that made it, and this call came from no agent chat Orca can verify on this computer. Run it from the chat's own agent, or give the wait to a bot with --bot <name>."
const BOT_CHAT =
  "This chat belongs to a bot: give the wait to its bot with --bot <name>, so it runs as the bot's other waits do."

/** `fork.chatWaits.create`: the wait, made by and for the verified calling chat. */
export async function forkCreateChatWait(
  context: RpcContext,
  params: ForkChatWaitCreate,
  tokens: () => Pick<OwnerTokenStore, 'verify'>,
  now = Date.now()
): Promise<Automation> {
  if (params.by <= now) {
    throw new InvalidArgumentError('--by must be a time in the future')
  }
  const session = sessionCallerOf(context.orchestrationCaller)?.sessionId
  const store = readAgentSessionRecordStore()
  if (!session || !store) {
    throw new InvalidArgumentError(NO_CHAT)
  }
  if (botOfSession(context.runtime.parts.bots.records, session)) {
    throw new InvalidArgumentError(BOT_CHAT)
  }
  const chat = createCanonicalOrcaSessionResolver(store)(session)
  const record = store.getRecord(chat)
  const agentId = record?.provider
  if (!record || !isTuiAgent(agentId)) {
    throw new InvalidArgumentError(NO_CHAT)
  }
  const maker = await forkAutomationMakerOfCaller(context, session, undefined, tokens)
  const once = { by: params.by }
  const wait = { name: params.name, prompt: params.prompt, once, ...EVENT_ONLY_SCHEDULE }
  // BAD-2114: a wait of its own that a person switched off is not made again unasked.
  await forkRequireAutomationRemakeRight(context, maker, wait)
  const automation = await runAsForkAutomationMaker(maker, () =>
    runAsForkChatWaitCreate(chat, () =>
      context.runtime.parts.commands.automations.create({
        ...wait,
        agentId,
        launchSetupPatch: { surface: 'chat' },
        workspace: `id:${record.location.workspaceId}`,
        workspaceMode: 'existing',
        reuseSession: true
      })
    )
  )
  recordAutomationSavedCard(session, 'created', automation)
  return automation
}
