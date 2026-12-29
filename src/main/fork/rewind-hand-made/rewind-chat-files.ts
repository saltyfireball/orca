// BAD-2233 (FORK.md "Turn checkpoints"): what a chat's agent wrote since a message, from its journal and
// the snapshots of the messages after it.
import type { AgentSessionJournalReads } from '../../native-chat/agent-session-journal/journal-reads'
import type { RewindCheckpointStorage } from '../../native-chat/checkpoints/rewind-checkpoint-storage'
import { forkAgentFilesSince, type ForkAgentFileChange } from './rewind-agent-files'
import { forkCheckAgentMade } from './rewind-agent-made'

export async function forkAgentFilesOfChat(input: {
  reads: Pick<AgentSessionJournalReads, 'canonicalItemId' | 'item' | 'visitItems'>
  storage: RewindCheckpointStorage
  sessionId: string
  itemId: string
  signal?: AbortSignal
}): Promise<ForkAgentFileChange[]> {
  const { reads, storage, sessionId, itemId, signal } = input
  const changes = await forkAgentFilesSince(reads, itemId, signal)
  if (!changes.some(({ made, from }) => made || from)) {
    return changes
  }
  const sequenceOf = async (id: string) =>
    (await reads.item(await reads.canonicalItemId(id)))?.sequence
  const since = await sequenceOf(itemId)
  const [target, rows] = await Promise.all([
    storage.read({ kind: 'lookup', sessionId, itemId }, signal),
    storage.read({ kind: 'list-session', sessionId }, signal)
  ])
  if (!target || since === undefined) {
    return []
  }
  const snapshots: { ref: string; sequence: number }[] = []
  for (const row of rows) {
    if (row.status === 'ready' && row.cwd === target.cwd && row.wslDistro === target.wslDistro) {
      const sequence = await sequenceOf(row.itemId)
      if (sequence !== undefined && sequence > since) {
        snapshots.push({ ref: row.checkpointRef, sequence })
      }
    }
  }
  return forkCheckAgentMade(changes, {
    cwd: target.cwd,
    linkedFolder: target.linkedFolder,
    wslDistro: target.wslDistro,
    snapshots,
    ...(signal ? { signal } : {})
  })
}
