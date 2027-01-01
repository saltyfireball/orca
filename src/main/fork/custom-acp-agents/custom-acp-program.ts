// BAD-2375 (FORK.md "Custom ACP agents"): whether a saved agent's own program is on this host. The
// one agent id `custom-acp` has only a stand-in command, so nothing host-wide can answer that.
import { delimiter, isAbsolute } from 'node:path'
import { resolveExecutableCommandAsync } from '#shared/shell/command-resolution/node-cli-command-async-resolution'
import { readWindowsDiscoveryPath } from '../../pty/environment/windows-app-path'

/** True only when a start in `env` cannot find `command` or may not run it; a relative program or
 *  PATH folder depends on the chat's folder, so it is left to the start. */
export async function customAcpProgramMissing(
  command: string,
  env: Readonly<Record<string, string>>
): Promise<boolean> {
  const pathEnv = readWindowsDiscoveryPath(env) ?? env.PATH ?? env.Path ?? ''
  if (!isAbsolute(command)) {
    const folders = pathEnv.split(delimiter).filter((folder) => folder.trim())
    if (/[\\/]/.test(command) || folders.some((folder) => !isAbsolute(folder))) {
      return false
    }
  }
  const homePath = env.HOME ?? env.USERPROFILE
  const found = await resolveExecutableCommandAsync(command, {
    pathEnv,
    ...(homePath ? { homePath } : {})
  })
  return found === null
}

export function customAcpProgramMissingText(name: string, command: string): string {
  return (
    `The custom agent ${name} did not start: its program ${command} was not found on this host, ` +
    `or cannot be run. Install the program again, or save ${name} with another one: ` +
    `orca agent custom add ${name} --command <program> --replace.`
  )
}
