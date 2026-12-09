import { accessSync, constants, existsSync } from 'node:fs'
import { access, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { DEFAULT_MAC_COMMAND_PATH } from '../../cli/installation/cli-install-constants'

/** The owner's explicit opt-in to the macOS admin-password prompt (BAD-949). */
export const CLI_ALLOW_ADMIN_ENV = 'ORCA_CLI_ALLOW_ADMIN'

export function isAdminPromptAllowed(env: NodeJS.ProcessEnv = process.env): boolean {
  return env[CLI_ALLOW_ADMIN_ENV] === '1'
}

type FolderLook = { exists: boolean; writable: boolean }

/** BAD-1652: what each command folder looked like, last time it was looked at. CliInstaller is
 *  built on every CLI status read, so the answer comes from here and a look again runs async. */
const folderLooks = new Map<string, FolderLook>()

/** One synchronous look, once, as this module loads: the default folder, on macOS only. */
function lookAtFolderOnce(folder: string): FolderLook {
  let writable = true
  try {
    accessSync(folder, constants.W_OK)
  } catch {
    writable = false
  }
  return { exists: existsSync(folder), writable }
}

if (process.platform === 'darwin') {
  const folder = dirname(DEFAULT_MAC_COMMAND_PATH)
  folderLooks.set(folder, lookAtFolderOnce(folder))
}

/** Looks at the folder again off the main thread; the next installer answers from it. */
export async function lookAtMacCommandFolder(folder: string): Promise<void> {
  const exists = await stat(folder).then(
    (found) => found.isDirectory(),
    () => false
  )
  const writable = await access(folder, constants.W_OK).then(
    () => true,
    () => false
  )
  folderLooks.set(folder, { exists, writable })
}

/**
 * The shell command goes to the system path only when its folder already exists and the user can
 * write it without an administrator password; otherwise to the user path (~/.local/bin/orca).
 * An unattended machine must never be left waiting on a password dialog: a folder not looked at
 * yet answers the user path.
 */
export function resolveMacCommandPath(args: {
  candidatePath: string
  homePath: string
  env?: NodeJS.ProcessEnv
  folderExists?: (folder: string) => boolean
  folderWritable?: (folder: string) => boolean
}): string {
  const folder = dirname(args.candidatePath)
  const userPath = join(args.homePath, '.local', 'bin', 'orca')
  let look: FolderLook | undefined
  if (args.folderExists && args.folderWritable) {
    look = { exists: args.folderExists(folder), writable: args.folderWritable(folder) }
  } else if (args.folderExists && !args.folderExists(folder)) {
    look = { exists: false, writable: false }
  } else {
    look = folderLooks.get(folder)
    void lookAtMacCommandFolder(folder)
  }
  if (!look?.exists) {
    return userPath
  }
  if (look.writable || isAdminPromptAllowed(args.env)) {
    return args.candidatePath
  }
  return userPath
}

/** The runner an installer gets unless the owner opted in: it refuses instead of prompting. */
export function refuseAdminPrompt(command: string): Promise<void> {
  void command
  return Promise.reject(
    new Error(
      'Registering the command there needs an administrator password, which Blackfish never asks for on its own. ' +
        `Use the user path (~/.local/bin/orca), or set ${CLI_ALLOW_ADMIN_ENV}=1 and register again.`
    )
  )
}

export function selectMacPrivilegedRunner(
  runner: (command: string) => Promise<void>,
  env: NodeJS.ProcessEnv = process.env
): (command: string) => Promise<void> {
  return isAdminPromptAllowed(env) ? runner : refuseAdminPrompt
}
