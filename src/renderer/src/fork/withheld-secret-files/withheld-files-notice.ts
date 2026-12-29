// BAD-2204 (FORK.md "Secret files stay out of generated texts"): tells the person which files a
// generated text was written without, while they can still take them out of the change.
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import {
  forkFirstLookAtSecretFiles,
  forkNamedSecretFiles
} from '../../../../shared/fork/secret-files'

const NOTICE_MS = 20_000

/**
 * Shows the files a generated text left out. The result keeps `withheldSecretFiles` only the first
 * time the workspace shows this list, so a one-click flow that finds it there stops once.
 */
export function forkNoticeWithheldFiles<T extends { success: boolean }>(
  workspace: { worktreeId?: string | null; worktreePath?: string | null },
  where: 'staged' | 'branch',
  result: T & { withheldSecretFiles?: string[] }
): T & { withheldSecretFiles?: string[] } {
  if (!result.success) {
    return result
  }
  const files = result.withheldSecretFiles ?? []
  const key = `${workspace.worktreeId ?? ''}|${workspace.worktreePath ?? ''}`
  const firstLook = forkFirstLookAtSecretFiles(key, files)
  if (files.length === 0) {
    return result
  }
  const names = { files: forkNamedSecretFiles(files) }
  toast.warning(
    where === 'staged'
      ? translate('fork.withheldFiles.staged', 'Staged, and may hold secrets: {{files}}', names)
      : translate(
          'fork.withheldFiles.branch',
          'On this branch, and may hold secrets: {{files}}',
          names
        ),
    {
      id: `fork-withheld-files-${where}`,
      description: translate(
        'fork.withheldFiles.leftOut',
        'The contents were left out of the text sent to the AI.'
      ),
      duration: NOTICE_MS
    }
  )
  return firstLook ? result : { ...result, withheldSecretFiles: undefined }
}

/** Why a one-click Create PR stopped, or null when it may go on. */
export function forkWithheldFilesStop(result: {
  success: boolean
  withheldSecretFiles?: string[]
}): string | null {
  return result.withheldSecretFiles?.length
    ? translate(
        'fork.withheldFiles.stopped',
        'Stopped: {{files}} may hold secrets. Take the file out of the change, or retry Create PR to include it.',
        { files: forkNamedSecretFiles(result.withheldSecretFiles) }
      )
    : null
}
