// Fork (BAD-2120): what a person sees when a repository inside the workspace holds work.
import { useEffect } from 'react'
import { toast } from 'sonner'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { Toaster } from '../../../ui/sonner'
import { nestedRepoRemovalMessage } from '../../../../../../shared/fork/nested-repo-removal'
import { DeleteWorktreeError } from './DeleteWorktreeError'
import { showDeleteWorktreeFailureToast } from './delete-worktree-failure-toast'

const message = nestedRepoRemovalMessage([
  { path: 'tools/clone', work: ['uncommitted changes', 'commits or a stash on no remote'] },
  { path: 'private/notes', work: ['uncommitted changes'] }
])

export const dialog = defineFixture({
  width: 460,
  render: () => (
    <DeleteWorktreeError message={message} canForceDelete forceDeleteReason="nested-repos" />
  )
})

function RefusalToast(): React.JSX.Element {
  useEffect(() => {
    showDeleteWorktreeFailureToast({
      error: message,
      canForceDelete: true,
      forceDeleteReason: 'nested-repos',
      onViewChanges: () => {},
      onForceDelete: () => {},
      onDeleteAnyway: () => {},
      worktreeId: 'demo::/made-up/workspace',
      executionHostId: null,
      worktreeName: 'made-up-workspace'
    })
    return () => {
      toast.dismiss()
    }
  }, [])
  return (
    <>
      <div className="h-[900px]" />
      <Toaster toastOptions={{ className: 'font-sans text-sm' }} />
    </>
  )
}

export const failureToast = defineFixture({
  width: 1280,
  render: () => <RefusalToast />,
  // The toast slides in.
  interact: () => new Promise((resolve) => setTimeout(resolve, 800))
})
