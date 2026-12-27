import { win32 as pathWin32 } from 'node:path'
import type { WindowsShellSpawnAttempt } from '../../providers/shell-launch/windows/shell-fallback-chain'

// BAD-1995: a PowerShell pane starts as `-NoLogo -NoExit -EncodedCommand <bootstrap>`. Endpoint
// security on managed Windows machines often refuses to create a PowerShell process whose command
// line carries an encoded command, so every PowerShell attempt failed and the chain opened cmd.exe
// in a pane the person had asked to be PowerShell. The same executables are tried once more with a
// plain interactive command line before cmd.exe; that pane is PowerShell without Orca's prompt
// marks, and a startup command is typed in rather than carried on the command line.

/** Plain interactive argv for a PowerShell retry: no encoded command, nothing for a policy to flag. */
export const POWERSHELL_PLAIN_RETRY_ARGS: readonly string[] = ['-NoLogo', '-NoExit']

function isPowerShellAttempt(attempt: WindowsShellSpawnAttempt): boolean {
  const name = pathWin32.basename(attempt.shellPath).toLowerCase()
  return name === 'pwsh.exe' || name === 'powershell.exe'
}

/** Inserts a plain retry of each PowerShell attempt after the last PowerShell attempt, so every
 *  encoded launch is tried first and every PowerShell is tried before cmd.exe. */
export function withPlainPowerShellRetries(
  attempts: readonly WindowsShellSpawnAttempt[]
): WindowsShellSpawnAttempt[] {
  const powerShell = attempts.filter(isPowerShellAttempt)
  if (powerShell.length === 0) {
    return [...attempts]
  }
  const plain = powerShell.map((attempt): WindowsShellSpawnAttempt => ({
    shellPath: attempt.shellPath,
    shellArgs: [...POWERSHELL_PLAIN_RETRY_ARGS],
    effectiveCwd: attempt.effectiveCwd,
    validationCwd: attempt.validationCwd,
    // The startup line no longer rides in argv; the spawner types it in as for any shell.
    startupCommandDeliveredInShellArgs: false,
    ...(attempt.startupCommand === undefined ? {} : { startupCommand: attempt.startupCommand })
  }))
  const lastPowerShell = attempts.findLastIndex(isPowerShellAttempt)
  return [...attempts.slice(0, lastPowerShell + 1), ...plain, ...attempts.slice(lastPowerShell + 1)]
}
