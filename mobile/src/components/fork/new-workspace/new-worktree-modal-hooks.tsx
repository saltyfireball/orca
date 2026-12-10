// Fork hooks for upstream's NewWorktreeModal (BAD-1650): batch start (SLRM-2395) and server setup
// (SLRM-2406) wired in here, so the stock modal takes them through one namespace import: the
// repositories hook under upstream's own name, one `useModalFork` call, and the form sheet and
// drawers under their own names with a `fork` prop (FORK.md).
import type { ReactNode } from 'react'
import { getProjectIdentityKey } from '../../../../../src/shared/project/host-setup/project-host-setup-projection'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import type {
  MobileWorkspaceRepo,
  NewWorktreeModalProps
} from '../../../new-workspace/creation/forms/new-worktree-modal-types'
import { NewWorktreeFormSheet as StockFormSheet } from '../../../new-workspace/creation/forms/NewWorktreeFormSheet'
import { NewWorktreeModalDrawers as StockDrawers } from '../../../new-workspace/creation/modal/NewWorktreeModalDrawers'
import type { useNewWorkspaceAgentSelection } from '../../../new-workspace/creation/runtime/use-new-workspace-agent-selection'
import { useNewWorkspaceRepositories as useStockRepositories } from '../../../new-workspace/creation/runtime/use-new-workspace-repositories'
import { useMobileForkBatchStart } from '../batch-start/MobileForkBatchStart'
import type { MobileForkServerSetupItem } from '../server-setup/mobile-fork-server-setup-rows'
import {
  useMobileForkServerRefresh,
  useMobileForkServerSetup
} from '../server-setup/MobileForkServerSetup'

// Upstream's own, through this import so the modal (at max-lines) keeps one import line for the fork.
export { useDesktopDefaultWorktreeHost } from '../../../new-workspace/creation/runtime/use-desktop-default-worktree-host'

type StockRepositories = ReturnType<typeof useStockRepositories>

/** What the fork's server setup needs from the repositories hook, and its reread. */
export type ForkRepos = Pick<StockRepositories, 'serverRepos' | 'allRepos' | 'selectedRepo'> & {
  refresh: () => void
}

/** Upstream's repositories hook with the server refresh before it (keep that order on a sync):
 *  a server set up from the phone bumps the generation, so the servers' lists are read again. */
export function useNewWorkspaceRepositories(
  args: Omit<Parameters<typeof useStockRepositories>[0], 'serverGeneration'>
): StockRepositories & { forkRepos: ForkRepos } {
  const refresh = useMobileForkServerRefresh()
  const stock = useStockRepositories({ ...args, serverGeneration: refresh.generation })
  const { serverRepos, allRepos, selectedRepo } = stock
  return { ...stock, forkRepos: { serverRepos, allRepos, selectedRepo, refresh: refresh.refresh } }
}

type AgentSelection = Pick<
  ReturnType<typeof useNewWorkspaceAgentSelection>,
  'pickerAgentOptions' | 'selectedAgent'
>

export type ModalFork = {
  sheet: { forkBatchToggle: ReactNode; forkBatchBody: ReactNode }
  items: MobileForkServerSetupItem[]
  start: (item: MobileForkServerSetupItem) => void
}

/** Batch start's switch and box, and the "Set up on SERVER..." run target rows with their
 *  progress, for the form sheet and the drawers below. */
export function useModalFork(
  props: NewWorktreeModalProps,
  { forkRepos: repos }: { forkRepos: ForkRepos },
  client: RpcClient | null,
  runtime: { runtimeSettings: unknown },
  agentSelection: AgentSelection,
  selectRepo: (repo: MobileWorkspaceRepo, clearRepoScopedSource: boolean) => void
): ModalFork {
  const { selectedRepo } = repos
  const batch = useMobileForkBatchStart({
    hostClient: props.client,
    repoClient: client,
    selectedRepo,
    runtimeSettings: runtime.runtimeSettings,
    agentOptions: agentSelection.pickerAgentOptions,
    selectedAgent: agentSelection.selectedAgent,
    onClose: props.onClose
  })
  const setup = useMobileForkServerSetup({
    desktopClient: props.client,
    serverClients: props.serverClients,
    listedServers: repos.serverRepos,
    hostLabelById: props.hostLabelById,
    repos: repos.allRepos,
    selectedProjectId: selectedRepo ? getProjectIdentityKey(selectedRepo) : null,
    runtimeSettings: runtime.runtimeSettings,
    refreshServers: repos.refresh,
    onSetUp: (repo) => selectRepo(repo, false)
  })
  return {
    sheet: {
      forkBatchToggle: (
        <>
          {setup.status}
          {batch.toggle}
        </>
      ),
      // A folder's form starts one workspace: no batch box.
      forkBatchBody: props.folderLaunch ? null : batch.body
    },
    items: setup.items,
    start: setup.start
  }
}

/** Upstream's form sheet with batch start's switch and box. */
export function NewWorktreeFormSheet({
  fork,
  ...props
}: Parameters<typeof StockFormSheet>[0] & { fork: ModalFork }) {
  return <StockFormSheet {...props} {...fork.sheet} />
}

/** Upstream's drawers with the "Set up on SERVER..." rows after the run targets. */
export function NewWorktreeModalDrawers({
  fork,
  ...props
}: Parameters<typeof StockDrawers>[0] & { fork: ModalFork }) {
  return (
    <StockDrawers
      {...props}
      runTargetPickerItems={[...props.runTargetPickerItems, ...fork.items]}
      onForkServerSetup={fork.start}
    />
  )
}
