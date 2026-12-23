// Command guards (FORK.md, BAD-2076): the files the terminal hook script and this host share for the
// time Orca does not answer (command-guards-unanswered-script.ts). They sit beside the hook endpoint
// file, whose folder the hook server names here. Small on purpose: the hook server is in the CLI's
// startup chunk, so this may not import the guard engine. Keep electron out of this file.
import { randomUUID } from 'node:crypto'
import { readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  COMMAND_GUARD_FALLBACK_FILE,
  COMMAND_GUARD_UNANSWERED_FILE,
  parseCommandGuardUnanswered,
  type CommandGuardUnanswered
} from '../../../shared/fork/command-guards-unanswered'

/** The lines the script obeys, from this host's settings. */
type FallbackLines = () => Promise<string[]>

let directory: string | null = null
let readLines: FallbackLines | null = null
let writing: Promise<void> = Promise.resolve()

/** Writes the script's file again; nothing until both the folder and the guards are known. */
export function publishCommandGuardFallback(): Promise<void> {
  const folder = directory
  const lines = readLines
  if (!folder || !lines || process.platform === 'win32') {
    return writing
  }
  writing = writing
    .then(async () => {
      const target = join(folder, COMMAND_GUARD_FALLBACK_FILE)
      const temp = `${target}.${randomUUID()}.tmp`
      await writeFile(temp, `${(await lines()).join('\n')}\n`, { mode: 0o600 })
      await rename(temp, target)
    })
    .catch((error: unknown) =>
      console.warn('[fork-command-guards] could not write the hook fallback', error)
    )
  return writing
}

/** Hook (the hook server, once its endpoint file is written): the folder both files are in. */
export function forkCommandGuardEndpointFolder(folder: string): void {
  directory = folder
  void publishCommandGuardFallback()
}

export function setCommandGuardFallbackLines(lines: FallbackLines | null): void {
  readLines = lines
  void publishCommandGuardFallback()
}

/** The last check Orca did not answer; null when none was noted. */
export async function lastUnansweredCommandGuard(): Promise<CommandGuardUnanswered | null> {
  if (!directory) {
    return null
  }
  const text = await readFile(join(directory, COMMAND_GUARD_UNANSWERED_FILE), 'utf8').catch(
    () => ''
  )
  return parseCommandGuardUnanswered(text)
}
