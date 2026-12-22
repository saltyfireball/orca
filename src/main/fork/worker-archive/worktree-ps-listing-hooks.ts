// Worker archive (FORK.md, BAD-1038): workspace-process-listing.ts sits at max-lines, so its
// summaries call takes the fork's orchestration db in place of upstream's own `worktreeId` line,
// and one of that file's imports comes through here (v1.4.305 merge).
import type { ForkRecordedBotsArgs } from './recorded-bot-owner'

export {
  loadWorktreePsHelpers,
  worktreePsView
} from '../../runtime/workspaces/process-listing/worktree-ps-viewer'

/** Upstream's `worktreeId` and the db the recorded bots are read from. */
export function forkWorktreePsArgs(
  worktreeId: string | undefined,
  forkOrchestrationDb: ForkRecordedBotsArgs['forkOrchestrationDb'] | null | undefined
): { worktreeId?: string } & ForkRecordedBotsArgs {
  return { worktreeId, forkOrchestrationDb: forkOrchestrationDb ?? undefined }
}
