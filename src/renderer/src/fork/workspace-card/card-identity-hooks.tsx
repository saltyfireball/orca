// Fork hook for card-identity-parts.tsx, which sits at max-lines: what the fork shows after a card's
// title rides one namespace import with the file's upstream line agent.
import type { WorktreeCardController } from '@/components/sidebar/workspace-card/controller/use-worktree-card-controller'
import { ForkClaudeAccountWorktreeChip } from '@/fork/claude-account-chip/ForkClaudeAccountChips'
import { ForkWorkerArchiveRowNote } from '@/fork/worker-archive/ForkWorkerArchiveRowNote'
import { ForkWorktreeTagChips } from '@/fork/workspace-tags/ForkWorktreeTagChips'

export { WorktreeCardLineAgent } from '@/components/sidebar/workspace-card/surface/WorktreeCardLineAgent'

export function ForkCardTitleExtras({
  worktree
}: Pick<WorktreeCardController, 'worktree'>): React.JSX.Element {
  return (
    <>
      <ForkClaudeAccountWorktreeChip worktreeId={worktree.id} />
      <ForkWorkerArchiveRowNote worktreeId={worktree.id} name={worktree.displayName} />
      <ForkWorktreeTagChips worktreeId={worktree.id} hostId={worktree.hostId} />
    </>
  )
}
