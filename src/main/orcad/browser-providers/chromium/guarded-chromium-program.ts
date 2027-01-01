// BAD-2385: agent-browser takes one program path and passes it only Chromium's switches, so a small
// script in the server's data folder starts guarded-chromium-entry with the real browser's path.
import { constants } from 'node:fs'
import { access, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { isBunAotExecutable, isBunStandaloneRuntime } from '#shared/runtime/bun-compiled-executable'
import { buildOrcaInternalChildArgs } from '#shared/runtime/orcad-internal-child'
import { quotePosixShell } from '#shared/shell/launch/shell-argument-quoting'
import { getForkedChildEntryPath } from '../../../worker-threads/forked-child-entry-path'

/** The program to give agent-browser: Chromium itself where a script cannot start. */
export async function guardedChromiumProgram(
  executablePath: string,
  statePath: string
): Promise<string> {
  if (process.platform === 'win32') {
    return executablePath
  }
  const entry = getForkedChildEntryPath('guarded-chromium-entry.js')
  const command = isBunAotExecutable()
    ? [process.execPath, ...buildOrcaInternalChildArgs('run-script', [entry])]
    : [process.execPath, entry]
  const runtime = isBunStandaloneRuntime() && !isBunAotExecutable() ? 'BUN_BE_BUN=1 ' : ''
  const script = join(statePath, 'guarded-chromium.sh')
  const line = `${runtime}exec ${[...command, executablePath].map(quotePosixShell).join(' ')} "$@"`
  try {
    await access(entry)
    await writeFile(`${script}.new`, `#!/bin/sh\n${line}\n`, { mode: 0o700 })
    await rename(`${script}.new`, script)
    // Also refused on a noexec mount.
    await access(script, constants.X_OK)
    return script
  } catch (error) {
    console.warn('[orcad] The browser starts without the check for elements that are gone:', error)
    return executablePath
  }
}
