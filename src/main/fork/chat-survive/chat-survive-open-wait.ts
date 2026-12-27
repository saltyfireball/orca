// BAD-1057: a chat's conversation can open while startup recovery has not yet claimed its
// broker. An open that finds no claim settles the chat's running turn as cut by the restart (a
// "Claude stopped while this response was in progress" row, its tool calls failed), though the
// provider is alive and the claim lands seconds later. An open for a chat whose earlier instance
// handed its broker over therefore waits for that recovery before it decides.
import { readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { isRecord } from './chat-survive-protocol'
import { chatSurviveEntryForSession } from './chat-survive-registry'
import { chatSurviveConfig } from './chat-survive-spawn'
import { chatSurviveBrokerAlive } from './chat-survive-sweep'

/** Recovery claims a broker within about two seconds; a chat nothing recovers is not held longer. */
export const CHAT_SURVIVE_OPEN_WAIT_MS = 6_000

const recoveries = new Map<string, PromiseWithResolvers<void>>()

function recovery(sessionId: string): PromiseWithResolvers<void> {
  let entry = recoveries.get(sessionId)
  if (!entry) {
    entry = Promise.withResolvers<void>()
    recoveries.set(sessionId, entry)
  }
  return entry
}

/** Startup recovery for these chats ended: each either holds its claim now or will not. */
export function noteChatSurviveRecoveryDone(ids: readonly string[]): void {
  for (const sessionId of ids) {
    recovery(sessionId).resolve()
  }
}

/** The earlier instance handed this chat's running broker over and nobody here owns it yet. */
async function handedOverBrokerAlive(sessionId: string): Promise<boolean> {
  const config = chatSurviveConfig()
  // A broker this instance runs is its own, until the quit hands it over.
  if (!config || chatSurviveEntryForSession(sessionId)?.state === 'live') {
    return false
  }
  try {
    const names = (await readdir(config.recordDir)).filter(
      (name) => name.startsWith(`${sessionId}.`) && name.endsWith('.json')
    )
    for (const name of names) {
      const raw: unknown = JSON.parse(await readFile(join(config.recordDir, name), 'utf8'))
      if (
        isRecord(raw) &&
        isRecord(raw.detached) &&
        typeof raw.brokerPid === 'number' &&
        chatSurviveBrokerAlive(raw.brokerPid)
      ) {
        return true
      }
    }
  } catch {
    // No record folder or an unreadable record: nothing handed over.
  }
  return false
}

/** Resolves once startup recovery has dealt with the chat's handed-over broker, or after the cap. */
export async function waitForChatSurviveRecoveryAtOpen(
  sessionId: string,
  timeoutMs = CHAT_SURVIVE_OPEN_WAIT_MS
): Promise<void> {
  if (!(await handedOverBrokerAlive(sessionId))) {
    return
  }
  let timer: NodeJS.Timeout | undefined
  await Promise.race([
    recovery(sessionId).promise,
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, timeoutMs)
    })
  ])
  clearTimeout(timer)
}

export function resetChatSurviveOpenWaitForTests(): void {
  recoveries.clear()
}
