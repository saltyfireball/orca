// BAD-2233 (FORK.md "Turn checkpoints"): what the rewind dialog asks about, read without a write.
import type { ForkRewindUnsure } from '#shared/fork/rewind-hand-made'
import type { StructuredAgentSessionLogger } from '../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import type { CheckpointGitTarget } from '../../native-chat/checkpoints/git-checkpoint-env'
import { restoreGitCheckpoint } from '../../native-chat/checkpoints/git-checkpoint-restore'
import type { RewindCheckpointRow } from '../../native-chat/checkpoints/rewind-checkpoint-storage'
import type { ForkAgentFileChange } from './rewind-agent-files'
import { rewindHandMade, rewindUnsureFiles } from './rewind-hand-made'

/** The dialog waits for this, then says that the list is not whole. */
const LOOK_MS = 10_000

export async function listRewindUnsureFiles(input: {
  target: CheckpointGitTarget
  row: RewindCheckpointRow
  agentFiles: readonly ForkAgentFileChange[]
  logger: StructuredAgentSessionLogger
}): Promise<ForkRewindUnsure> {
  const { target, row } = input
  const forkHandMade = rewindHandMade(row.cwd, input.agentFiles)
  const deadline = AbortSignal.timeout(LOOK_MS)
  let whole = false
  try {
    whole = await restoreGitCheckpoint(
      {
        ...target,
        forkHandMade,
        forkLinks: { found: new Set() },
        signal: target.signal ? AbortSignal.any([target.signal, deadline]) : deadline
      },
      row.checkpointRef,
      { forkLookOnly: true, capturedAtMs: row.workspaceClockMs ?? null }
    )
  } catch (error) {
    if (!target.signal?.aborted) {
      input.logger.warn('listing the files a rewind would ask about failed', {
        scope: 'rewind-checkpoint-unsure-files',
        sessionId: row.sessionId,
        itemId: row.itemId,
        error
      })
    }
  }
  // A stopped look can also end without an error.
  return {
    ...rewindUnsureFiles(forkHandMade),
    ...(whole && !deadline.aborted ? {} : { filesListCut: true })
  }
}
