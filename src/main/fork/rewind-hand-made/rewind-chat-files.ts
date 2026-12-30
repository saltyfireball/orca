// BAD-2233 (FORK.md "Turn checkpoints"): what a chat's agent wrote since a message, from its journal and
// the snapshots of the messages after it.
import type { AgentSessionJournalReads } from '../../native-chat/agent-session-journal/journal-reads'
import type { RewindCheckpointStorage } from '../../native-chat/checkpoints/rewind-checkpoint-storage'
import { forkAgentFilesSince } from './rewind-agent-files'
import { forkReplayAgentFiles, type ForkAgentFile } from './rewind-agent-made'

export async function forkAgentFilesOfChat(input: {
  reads: Pick<AgentSessionJournalReads, 'canonicalItemId' | 'item' | 'visitItems'>
  storage: RewindCheckpointStorage
  sessionId: string
  itemId: string
  signal?: AbortSignal
}): Promise<ForkAgentFile[]> {
  const { reads, storage, sessionId, itemId, signal } = input
  const changes = await forkAgentFilesSince(reads, itemId, signal)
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
  const snapshots: { ref: string | null; sequence: number }[] = []
  for (const row of rows) {
    const sequence = await sequenceOf(row.itemId)
    if (sequence !== undefined && sequence > since) {
      const ofFolder = row.cwd === target.cwd && row.wslDistro === target.wslDistro
      snapshots.push({
        ref: ofFolder && row.status === 'ready' ? row.checkpointRef : null,
        sequence
      })
    }
  }
  return forkReplayAgentFiles(changes, {
    cwd: target.cwd,
    linkedFolder: target.linkedFolder,
    wslDistro: target.wslDistro,
    snapshots,
    ...(signal ? { signal } : {})
  })
}
