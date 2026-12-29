// BAD-2204: the phone's words for the files a generated text was written without.
import {
  forkFirstLookAtSecretFiles,
  forkNamedSecretFiles
} from '../../../../src/shared/fork/secret-files'
import { translate } from '../../i18n/mobile-i18n'

type Withheld = { success: boolean; withheldSecretFiles?: string[] }

/** The notice under a text the person can still edit; null when nothing was left out. */
export function forkWithheldFilesNotice(worktreeId: string, result: Withheld): string | null {
  const files = result.withheldSecretFiles ?? []
  forkFirstLookAtSecretFiles(worktreeId, files)
  if (files.length === 0) {
    return null
  }
  return translate(
    'fork.withheldFiles.notice',
    'In this change, and may hold secrets: {{files}}. The contents were left out of the text sent to the AI.',
    { files: forkNamedSecretFiles(files) }
  )
}

/** Why a one-tap Create PR stops before it commits; null once the person has seen the list. */
export function forkWithheldFilesStop(worktreeId: string, result: Withheld): string | null {
  const files = result.withheldSecretFiles ?? []
  return forkFirstLookAtSecretFiles(worktreeId, files)
    ? translate(
        'fork.withheldFiles.stopped',
        'Stopped: {{files}} may hold secrets. Take the file out of the change, or retry Create PR to include it.',
        { files: forkNamedSecretFiles(files) }
      )
    : null
}
