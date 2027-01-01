// The one store subscription of the account chips and their move menus (SLRM-1503, BAD-2383).
import {
  ACTIVE_OWNER_FIELDS,
  OWNER_FIELDS
} from '@/runtime/sync-runtime-graph/catalog-owner-equality'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import type { ClaudeChipState } from './claude-chip-evidence'

/** `select` must return a string or null, so a write that changes nothing here redraws nothing. */
export function useClaudeChipState<R extends string | null>(
  select: (state: ClaudeChipState) => R
): R {
  return useAppStoreFields(
    [
      ...OWNER_FIELDS,
      ...ACTIVE_OWNER_FIELDS,
      'agentStatusByPaneKey',
      'unifiedTabsByWorktree',
      'tabsByWorktree',
      'terminalLayoutsByTabId',
      // Whether a local worktree runs in WSL, where the move menu is left out.
      'projects',
      'activeRepoId'
    ],
    select
  )
}
