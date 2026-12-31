// BAD-2285: before a browser command of a chat or terminal here goes to a paired computer, this
// computer's own Orca says which permission mode it has. No answer (an older or closed app) sends the
// command as before.
import { FORK_BROWSER_OPENS_TAB, forkBrowserCallMayAsk } from '#shared/fork/browser-tab-ask'
import type { ForkBrowserChatWordReply } from '#shared/fork/browser-chat-word'
import type { RuntimeOrchestrationEnvelope } from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
import { createChatCallerEvidence } from '../orchestration/identity/orchestration-compatibility-envelope'

const LOCAL_ANSWER_MS = 10_000

export async function forkWithBrowserChatWord(
  userDataPath: string,
  method: string,
  envelope: RuntimeOrchestrationEnvelope,
  env: NodeJS.ProcessEnv = process.env
): Promise<RuntimeOrchestrationEnvelope> {
  if (
    (!forkBrowserCallMayAsk(method) && !FORK_BROWSER_OPENS_TAB.has(method)) ||
    (!createChatCallerEvidence(env) && !env.ORCA_TERMINAL_HANDLE)
  ) {
    return envelope
  }
  try {
    const { RuntimeClient } = await import('../runtime/client.js')
    const local = new RuntimeClient(userDataPath, LOCAL_ANSWER_MS, null, null)
    const { result } = await local.call<ForkBrowserChatWordReply>('fork.browserTabs.caller', {})
    return result.chat ? { ...envelope, forkBrowserChat: result.chat } : envelope
  } catch {
    return envelope
  }
}
