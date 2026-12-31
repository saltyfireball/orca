// BAD-2307: a host with no Trash keeps a folder over the repositories in it and names their work;
// the person is asked once more. The way back is focused, so a second Enter deletes nothing.
import { readNestedRepoDeleteRefusal } from '#shared/fork/nested-repo-delete'
import { translate } from '@/i18n/i18n'
import type { ConfirmationDialogContextValue } from '@/lib/confirmation/confirmation-dialog-context'
import { readIpcErrorMessage } from '@/runtime/errors/ipc-error'

type NestedRepoYes = { forkDeleteNestedRepos?: true }

/** Null when the person keeps the folder. */
export async function forkDeleteAskingForNestedRepos<T>(
  confirm: ConfirmationDialogContextValue,
  beforeRetry: () => void,
  run: (yes: NestedRepoYes) => Promise<T>
): Promise<T | null> {
  try {
    return await run({})
  } catch (error) {
    const refusal = readNestedRepoDeleteRefusal(readIpcErrorMessage(error))
    if (!refusal) {
      throw error
    }
    const confirmed = await confirm({
      title: translate('fork.nestedRepoDiscard.title', 'Delete a separate repository too?'),
      description: [
        refusal,
        translate(
          'fork.nestedRepoDiscard.description',
          'It was kept because it may hold work that exists nowhere else. Push that work or move it out to keep it. Deleting cannot be undone.'
        )
      ].join('\n'),
      descriptionClassName: 'break-words',
      cancelLabel: translate('fork.nestedRepoDiscard.keep', 'Keep'),
      confirmLabel: translate('fork.nestedRepoDiscard.confirm', 'Delete anyway'),
      confirmVariant: 'destructive',
      initialFocus: 'cancel',
      ignoresOpeningGesture: true
    })
    if (!confirmed) {
      return null
    }
    beforeRetry()
    return run({ forkDeleteNestedRepos: true })
  }
}
