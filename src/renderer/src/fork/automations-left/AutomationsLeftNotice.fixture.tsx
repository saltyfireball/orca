import { defineFixture } from '../../component-fixtures/component-fixture'
import DeleteThreadDialog from '@/components/sidebar/workspace-actions/deletion/DeleteThreadDialog'
import DeleteWorktreeDialog from '@/components/sidebar/workspace-actions/deletion/DeleteWorktreeDialog'
import type { Repo } from '#shared/repository/repo-types'
import type { Worktree } from '#shared/worktree/types'

const repo: Repo = { id: 'lab', path: '/srv/lab', displayName: 'lab', badgeColor: '', addedAt: 1 }

const worktree: Worktree = {
  id: 'lab::/srv/lab-reports',
  repoId: repo.id,
  path: '/srv/lab-reports',
  displayName: 'reports',
  branch: 'reports',
  head: 'abc123',
  isBare: false,
  isMainWorktree: false,
  comment: '',
  linkedIssue: null,
  linkedPR: null,
  linkedLinearIssue: null,
  isArchived: false,
  isUnread: false,
  isPinned: false,
  sortOrder: 0,
  lastActivityAt: 1
}

function answerAutomations(names: readonly string[], workspaceId: string): void {
  const automations = names.map((name, index) => ({
    id: `a${index}`,
    name,
    enabled: true,
    workspaceMode: 'existing',
    workspaceId
  }))
  const call = async ({ method }: { method: string }) => {
    const result = method === 'automation.list' ? { automations, items: [] } : {}
    return { id: 'fixture', ok: true as const, result, _meta: { runtimeId: 'fixture' } }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the notice makes only these two calls.
  window.api.runtime.call = call as unknown as typeof window.api.runtime.call
}

function worktreeQuestion(names: readonly string[]) {
  return defineFixture({
    width: 640,
    store: {
      repos: [repo],
      worktreesByRepo: { [repo.id]: [worktree] },
      gitStatusHostByWorktree: { [worktree.id]: 'local' },
      gitStatusByWorktree: { [worktree.id]: [] },
      activeModal: 'delete-worktree',
      modalData: { worktreeId: worktree.id }
    },
    setup: () => {
      answerAutomations(names, worktree.id)
      window.api.git.atRiskLocalFiles = async () => ({
        count: 0,
        samplePaths: [],
        paths: [],
        complete: true
      })
    },
    render: () => (
      <div className="h-[440px] bg-background">
        <DeleteWorktreeDialog />
      </div>
    )
  })
}

export const oneAutomation = worktreeQuestion(['Nightly report'])
export const manyAutomations = worktreeQuestion([
  'Nightly report',
  'Weekly summary of everything that landed on main',
  'Dependency check',
  'Morning digest',
  'Stale branches',
  'Coverage',
  'Flaky tests'
])
export const noAutomation = worktreeQuestion([])

export const thread = defineFixture({
  width: 640,
  store: {
    activeModal: 'delete-thread',
    modalData: {
      targets: [
        {
          ownerChanged: () => false,
          folderWorkspaceId: 'one',
          executionHostId: 'local',
          folderPath: '/threads/one'
        }
      ],
      name: 'New thread',
      keptFolders: [],
      keepsFilesOn: []
    }
  },
  setup: () => answerAutomations(['Nightly report'], 'folder:one'),
  render: () => (
    <div className="h-[300px] bg-background">
      <DeleteThreadDialog />
    </div>
  )
})
