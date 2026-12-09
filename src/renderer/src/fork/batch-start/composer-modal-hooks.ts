// Fork hooks for NewWorkspaceComposerModal.tsx (batch start, SLRM-2395, FORK.md). That upstream file
// sits at the 400-line limit, so batch start's switch, box and mode come through one namespace
// import there, with six of the file's own one-name imports (BAD-1640).
export { ForkBatchStartModeSwitch, useForkBatchStartMode } from './ForkBatchStartModeSwitch'
export { ForkBatchStartIn } from './ForkBatchStartIn'
export { dismissVisibleSparsePresetEditor } from '@/components/sparse/sparse-preset-draft'
export { restoreAgentSettingsInvoker } from '@/components/agent/restore-agent-settings-invoker'
export { useComposerHostedAddProject } from '@/components/new-workspace/project-selection/use-composer-hosted-add-project'
export { isScreenSubmitShortcut } from '@/lib/keyboard/screen-submit-shortcut'
export { getFolderWorkspacePrimaryActionLabel } from '@/components/sidebar/workspace-creation/folder/folder-workspace-source-selection'
export { useAgentMenuObservation } from '@/components/agent/launch-menu/use-new-tab-agent-menu-rows'
