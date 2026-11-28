import { accessSync, constants, existsSync } from 'node:fs'
import { dirname, join } from 'node:path'

/** The owner's explicit opt-in to the macOS admin-password prompt (BAD-949). */
export const CLI_ALLOW_ADMIN_ENV = 'ORCA_CLI_ALLOW_ADMIN'

export function isAdminPromptAllowed(env: NodeJS.ProcessEnv = process.env): boolean {
  return env[CLI_ALLOW_ADMIN_ENV] === '1'
}

/**
 * The shell command goes to the system path only when its folder already exists and the user can
 * write it without an administrator password; otherwise to the user path (~/.local/bin/orca).
 * An unattended machine must never be left waiting on a password dialog.
 */
export function resolveMacCommandPath(args: {
  candidatePath: string
  homePath: string
  env?: NodeJS.ProcessEnv
  folderExists?: (folder: string) => boolean
  folderWritable?: (folder: string) => boolean
}): string {
  const folder = dirname(args.candidatePath)
  const exists = args.folderExists ?? existsSync
  const writable = args.folderWritable ?? isWritableFolder
  const userPath = join(args.homePath, '.local', 'bin', 'orca')
  if (!exists(folder)) {
    return userPath
  }
  if (writable(folder) || isAdminPromptAllowed(args.env)) {
    return args.candidatePath
  }
  return userPath
}

function isWritableFolder(folder: string): boolean {
  try {
    accessSync(folder, constants.W_OK)
    return true
  } catch {
    return false
  }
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
