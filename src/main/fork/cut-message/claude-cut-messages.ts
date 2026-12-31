// Whether Claude had saved a message before Orca stopped, read from its own transcript (BAD-2311).
import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { createInterface } from 'node:readline'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import { claudePromptUuidForSubmission } from '../../claude/structured/lifecycle/claude-structured-session-id'
import {
  claudeGoneRunHead,
  findTranscript
} from '../../claude/transcripts/claude-gone-run-catch-up'
import type { ForkCutMessageInput, ForkCutMessageProof } from './cut-message-types'

const READ_MS = 15_000

/** Unsure unless the whole transcript was read, or the chat never had one. */
export async function findClaudeCutMessages(
  input: ForkCutMessageInput
): Promise<ForkCutMessageProof | null> {
  const { record, clientMessageIds, startedBefore } = input
  const head = claudeGoneRunHead(record)
  if (!head) {
    return null
  }
  const signal = AbortSignal.timeout(READ_MS)
  const uuids = new Map(
    clientMessageIds.map((id) => [
      claudePromptUuidForSubmission(record.sessionId, agentJournalSubmissionKey(id)),
      id
    ])
  )
  const proof = new Map<string, 'stored' | 'missing' | 'unsure'>()
  const found = await findTranscript(record, head.providerSessionId, record.launchDirectory, signal)
  if (!found) {
    // Claude makes the file with its first message, so only a first turn can have none.
    return new Map(clientMessageIds.map((id) => [id, startedBefore ? 'unsure' : 'missing']))
  }
  const { size } = await stat(found.filePath)
  const file = createReadStream(found.filePath, { encoding: 'utf8', signal })
  // A stream error ends readline quietly; the bytes read below tell a short read.
  file.on('error', () => {})
  let whole = true
  for await (const line of createInterface({ input: file, crlfDelay: Infinity })) {
    for (const [uuid, id] of uuids) {
      if (line.includes(uuid) && proof.get(id) !== 'stored') {
        // Queued inside Claude is not the same as read by it.
        proof.set(id, line.includes('"queue-operation"') ? 'unsure' : 'stored')
      }
    }
    whole = line === '' || line.endsWith('}')
  }
  const missing = whole && !signal.aborted && file.bytesRead >= size ? 'missing' : 'unsure'
  return new Map(clientMessageIds.map((id) => [id, proof.get(id) ?? missing]))
}
