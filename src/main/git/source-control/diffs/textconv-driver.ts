import {
  IMAGE_AND_PDF_PREVIEW_MIME_TYPES,
  filePreviewExtension
} from '#shared/file-preview/file-preview-kind'

import {
  type GitRuntimeOptions,
  gitReadOptionsForWorktree
} from '../../command-runner/git-runtime-options'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { gitReportedPath } from '../git-pathspec'
import { forkTextconvAllowed } from '../../../fork/diff-programs/diff-programs-off'
import { readStampedGitConfig } from '../input-stamps/stamped-git-config'

/** Image/PDF diffs preview the stored bytes, so a diff driver must not replace them. */
export function isImageOrPdfPreviewPath(filePath: string): boolean {
  return !!IMAGE_AND_PDF_PREVIEW_MIME_TYPES[filePreviewExtension(filePath)]
}

/** Whether the path's `diff=<driver>` sets a `textconv` this diff may run; never rejects. */
export async function hasTextconvDriver(
  worktreePath: string,
  filePath: string,
  options: GitRuntimeOptions = {}
): Promise<boolean> {
  return (await readTextconvDriver(worktreePath, filePath, options)) === 'runs'
}

/** Fork (BAD-2306): `held` is a driver only an untrusted checkout names; never rejects. */
export async function readTextconvDriver(
  worktreePath: string,
  filePath: string,
  options: GitRuntimeOptions = {}
): Promise<'runs' | 'held' | null> {
  const driver = await findTextconvDriver(worktreePath, filePath, options)
  if (driver === null) {
    return null
  }
  const allowed = await forkTextconvAllowed(worktreePath, driver, options).catch(() => false)
  return allowed ? 'runs' : 'held'
}

async function findTextconvDriver(
  worktreePath: string,
  filePath: string,
  options: GitRuntimeOptions
): Promise<string | null> {
  if (options.signal?.aborted || isImageOrPdfPreviewPath(filePath)) {
    return null
  }
  const gitPath = gitReportedPath(filePath, worktreePath, options)
  const readOptions = gitReadOptionsForWorktree(worktreePath, options)
  try {
    // If effective Git config defines no `diff.<driver>.textconv`, no path can match a textconv driver.
    const stampedConfig = await readStampedGitConfig(worktreePath, options)
    if (stampedConfig && stampedConfig.diffTextconvDrivers.size === 0) {
      return null
    }
    const { stdout } = await gitExecFileAsync(
      ['check-attr', '-z', 'diff', '--', gitPath],
      readOptions
    )
    // -z output is `<path>\0diff\0<value>\0`; set/unset/unspecified name no driver.
    const driver = stdout.split('\0')[2]
    if (!driver || driver === 'set' || driver === 'unset' || driver === 'unspecified') {
      return null
    }
    if (stampedConfig) {
      return stampedConfig.diffTextconvDrivers.has(driver) ? driver : null
    }
    // `git config --get` exits 1 when the driver has no textconv.
    const { stdout: textconv } = await gitExecFileAsync(
      ['config', '--get', `diff.${driver}.textconv`],
      readOptions
    )
    return textconv.trim() !== '' ? driver : null
  } catch {
    return null
  }
}
