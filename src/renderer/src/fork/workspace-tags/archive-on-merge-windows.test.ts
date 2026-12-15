// BAD-1818: archive on merge with several app windows. The main window runs the one check, a
// workspace another window holds (main's ownership snapshot, or a tab window showing part of it)
// is left alone until that window lets it go, and a second window archives nothing. The real
// check and the real window ownership client; the store state, the review read, the agent rows
// and the snooze list are stand-ins.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Worktree } from '../../../../shared/worktree/types'
import {
  MAIN_WINDOW_KEY,
  workspaceIdentityOf
} from '../../../../shared/window-ownership/window-claims'
import { setWindowOwnershipSnapshot } from '@/lib/workspace/ownership/window-ownership-client'
import { forkArchiveOnMergeCheck } from './ForkArchiveOnMergeWatcher'

const { state } = vi.hoisted(() => ({ state: { current: {} as Record<string, unknown> } }))
vi.mock('@/store', () => ({ useAppStore: { getState: () => state.current } }))
vi.mock('../snooze/snooze-watch', () => ({ isForkSnoozeWorktreeMerged: () => true }))
vi.mock('../snooze/snooze-client', () => ({ readForkSnoozeEntries: () => [] }))
vi.mock('@/components/sidebar/workspace-card/activity/worktree-agent-rows-projection', () => ({
  createWorktreeAgentRowsSelector: () => () => []
}))

const worktree = (id: string): Worktree =>
  ({
    id,
    hostId: 'local',
    branch: `feature-${id}`,
    isArchived: false,
    isMainWorktree: false
  }) as unknown as Worktree
const A = worktree('repo-1::/ws/a')
const B = worktree('repo-1::/ws/b')
const C = worktree('repo-1::/ws/c')

function archivedNow(): string[] {
  const archived: string[] = []
  forkArchiveOnMergeCheck(new Map(), (_state, w) => archived.push(w.id))
  return archived
}

function secondWindowHolds(workspace: Worktree | null, tab?: Worktree): void {
  const identity = (w: Worktree) => workspaceIdentityOf('local', w.id)
  setWindowOwnershipSnapshot({
    claims: workspace
      ? [
          {
            windowKey: 'window-2',
            windowNumber: 2,
            claims: [{ kind: 'workspace', hostId: 'local', workspaceKey: workspace.id }]
          }
        ]
      : [],
    ownerByWorkspace: workspace ? { [identity(workspace)]: 'window-2' } : {},
    ...(tab
      ? { splitByWorkspace: { [identity(tab)]: [{ windowKey: 'tab-3', tabIds: ['t1'] }] } }
      : {})
  })
}

describe('archive on merge with a second window (BAD-1818)', () => {
  beforeEach(() => {
    // The main window shows A; B moved to a second window.
    state.current = {
      settings: { forkArchiveOnMerge: true },
      activeWorktreeId: A.id,
      worktreesByRepo: { 'repo-1': [A, B, C] }
    }
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} })
  })

  it('leaves a merged workspace open in a second window, and archives it once that window closes', () => {
    secondWindowHolds(B)
    expect(archivedNow()).toEqual([C.id])
    secondWindowHolds(null)
    expect(archivedNow()).toEqual([B.id, C.id])
  })

  it('leaves a workspace a tab window shows part of', () => {
    secondWindowHolds(null, C)
    expect(archivedNow()).toEqual([B.id])
  })

  it('runs in the main window only', () => {
    secondWindowHolds(B)
    vi.stubGlobal('window', {
      api: { ownership: { windowKey: 'window-2', windowKind: 'workspace', get: vi.fn() } }
    })
    expect(archivedNow()).toEqual([])
    vi.stubGlobal('window', { api: { ownership: { windowKey: MAIN_WINDOW_KEY } } })
    setWindowOwnershipSnapshot(
      {
        claims: [],
        ownerByWorkspace: { [workspaceIdentityOf('local', B.id)]: 'window-2' }
      },
      { hydrated: true }
    )
    expect(archivedNow()).toEqual([C.id])
  })
})
