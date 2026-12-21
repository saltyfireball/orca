// BAD-1958: adb an agent runs from its own shell never passes Orca's device input, so it did not
// close BAD-1912's person copy window. The command guard's PreToolUse read hands each agent shell
// command here first: an adb call closes the window of the device its `-s` names, or of every
// device when it names none (the only device, ANDROID_SERIAL, -d, -e, -t) or cannot be read.
import { readShellCommands } from '../../../shared/fork/command-guards-shell'
import {
  forkNoteOtherDeviceInput,
  forkNoteOtherInputOnEveryDevice
} from './android-clipboard-person'

const NAMES_ADB = /(^|[^A-Za-z0-9_.-])adb(\.exe)?($|[^A-Za-z0-9_-])/i
const LITERAL_SERIAL = /^[A-Za-z0-9._:-]+$/

/** The serials an agent's shell command drives with adb, `'every'` when unknown, null with no adb. */
export function agentAdbSerials(command: string): string[] | 'every' | null {
  if (!NAMES_ADB.test(command)) {
    return null
  }
  const { commands, problem } = readShellCommands(command, null, null)
  const calls = commands.filter((call) => /^adb(\.exe)?$/i.test(call.name))
  if (calls.length === 0) {
    // adb in a command the reader could not follow may still run.
    return problem ? 'every' : null
  }
  const serials: string[] = []
  for (const call of calls) {
    const at = call.args.indexOf('-s')
    const serial = at === -1 ? undefined : call.args[at + 1]
    if (!serial || !LITERAL_SERIAL.test(serial)) {
      return 'every'
    }
    serials.push(serial)
  }
  return serials
}

/** Closes the person copy window of each device the agent's command drives with adb. */
export function forkNoteAgentShellAdb(command: string): void {
  try {
    const serials = agentAdbSerials(command)
    if (serials === 'every') {
      forkNoteOtherInputOnEveryDevice()
    } else {
      serials?.forEach((serial) => forkNoteOtherDeviceInput(serial))
    }
  } catch {
    forkNoteOtherInputOnEveryDevice()
  }
}

/**
 * BAD-1997: a Codex chat runs with Orca's hooks off, so no PreToolUse reads its shell calls. Its
 * app server's item/started for a command execution is read the same way instead (replays skipped
 * by the caller).
 */
export function forkNoteCodexItemStarted(method: string, params: unknown): void {
  if (method !== 'item/started' || typeof params !== 'object' || params === null) {
    return
  }
  const item = (params as { item?: unknown }).item
  if (typeof item !== 'object' || item === null) {
    return
  }
  const { type, command } = item as { type?: unknown; command?: unknown }
  if (type === 'commandExecution' && typeof command === 'string') {
    forkNoteAgentShellAdb(command)
  }
}
