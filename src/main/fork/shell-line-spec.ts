// BAD-1638: a user's one-line command through the system shell, the way Node's `shell: true` runs
// it, as a process-host spec (process-host spawns with shell off).
export type ShellLineSpec = {
  program: string
  args: string[]
  windowsVerbatimArguments?: boolean
}

export function shellLineSpec(
  command: string,
  platform: NodeJS.Platform = process.platform
): ShellLineSpec {
  return platform === 'win32'
    ? {
        program: process.env.ComSpec || 'cmd.exe',
        args: ['/d', '/s', '/c', `"${command}"`],
        windowsVerbatimArguments: true
      }
    : { program: '/bin/sh', args: ['-c', command] }
}
