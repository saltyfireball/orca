// BAD-2116 (FORK.md "A chat is named only from its own process"): bot calls carry the asking chat as
// `callerSessionId`, the caller's own word, and leaving it out passed for the owner. These calls take
// it from the process that calls, so a look-around run or a teammate's chat keeps its limits whatever
// it sends. The window, a phone and a paired computer go as before, and so does the CLI in a shell
// that no chat is known to run.
// Keep electron out of this file: orcad loads it.
import { LOOK_AROUND_REFUSAL } from '../../bots/bot-look-around-policy'
import { ensurePersistedStructuredAgentSessionHostUnlessRefused } from '../../runtime/agent-session/installation/structured-agent-session-host-refusal'
import { InvalidArgumentError, type RpcContext } from '../../runtime/rpc/core'
import { forkAskingChat } from './session-caller-process'

/** `chat`: the handler reads `callerSessionId`. `look`: it reads none; only a look-around run is refused. */
export const FORK_BOT_CALLS_BY_PROCESS: Readonly<Record<string, 'chat' | 'look'>> = {
  'bots.tools.add': 'chat',
  'bots.tools.update': 'chat',
  'bots.tools.remove': 'chat',
  'bots.tools.connect': 'chat',
  'bots.tools.finishSignIn': 'chat',
  'bots.tools.signIn.start': 'chat',
  'bots.tools.signIn.wait': 'chat',
  'bots.tools.signIn.finish': 'chat',
  'bots.tools.signIn.cancel': 'chat',
  'bots.chats.close': 'chat',
  'bots.chats.open': 'chat',
  'bots.chat.reset': 'chat',
  'bots.lookAround.set': 'chat',
  'bots.suggest': 'chat',
  'bots.work.forget': 'chat',
  'bots.import.plan': 'chat',
  'bots.import.done': 'chat',
  'bots.createOffer': 'chat',
  'bots.connector.offer': 'chat',
  'bots.googleSetup.read': 'chat',
  'bots.googleSetup.write': 'chat',
  'bots.composio.setup': 'chat',
  'bots.composio.events': 'chat',
  'bots.composio.connect': 'look',
  'bots.composio.cancelConnect': 'look',
  'bots.composio.disconnect': 'look',
  'bots.composio.add': 'look',
  'bots.composio.remove': 'look'
}

type Handler = (params: unknown, context: RpcContext) => unknown

function byProcess(name: string, reads: 'chat' | 'look', run: Handler): Handler {
  const checked = async (params: unknown, context: RpcContext): Promise<unknown> => {
    const { runtime } = context
    // Which chat runs where is read from the chat host's records.
    await ensurePersistedStructuredAgentSessionHostUnlessRefused(() =>
      runtime.parts.chatHost.ensureStructuredAgentSessionHost()
    )
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: every listed call parses to an object; the one field is optional.
    const given = params as { callerSessionId?: string }
    const asking = await forkAskingChat(context, given.callerSessionId, name)
    if (reads === 'chat') {
      return run(asking ? { ...given, callerSessionId: asking } : given, context)
    }
    if (asking && runtime.parts.bots.lookAround?.botOfLook(asking)) {
      throw new InvalidArgumentError(LOOK_AROUND_REFUSAL)
    }
    return run(params, context)
  }
  // Every other caller starts the handler in the same tick, as upstream does.
  return (params, context) =>
    context.caller?.kind === 'local-cli' ? checked(params, context) : run(params, context)
}

/** Upstream hook (`bot-rpc-methods.ts`): the same list, whose listed calls ask the process first. */
export function forkBotCallsByProcess<M extends readonly object[]>(methods: M): M {
  const wrapped = methods.map((method) => {
    const name = 'name' in method && typeof method.name === 'string' ? method.name : ''
    if (!Object.hasOwn(FORK_BOT_CALLS_BY_PROCESS, name)) {
      return method
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: every listed call is a one-shot handler.
    const { handler } = method as { handler: Handler }
    return { ...method, handler: byProcess(name, FORK_BOT_CALLS_BY_PROCESS[name]!, handler) }
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: same methods in the same order, with the same params and results.
  return wrapped as unknown as M
}
