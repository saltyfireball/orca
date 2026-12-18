// BAD-1912: a device's clipboard reaches the host's only right after a person's own input in the
// stream pane. Anything else that acts on the device (an agent's orca emulator tap, type, gesture,
// button, rotate, exec, install, launch or permission) closes the window, so text an agent makes
// the device copy never lands on the clipboard the person pastes from.

/** Long enough for a long-press, a selection and a tap on Copy; short enough to end with the person. */
export const PERSON_COPY_WINDOW_MS = 10_000

type LastInput = { by: 'person' | 'other'; at: number }

const lastInputs = new Map<string, LastInput>()

/** Input a person sent from the stream pane (the window's touch and keyboard IPC). */
export function forkNotePersonDeviceInput(serial: string, now = Date.now()): void {
  lastInputs.set(serial, { by: 'person', at: now })
}

/** Anything that acts on the device without a person's input in the pane. */
export function forkNoteOtherDeviceInput(serial: string, now = Date.now()): void {
  lastInputs.set(serial, { by: 'other', at: now })
}

/** BAD-1958: an agent's adb that names no device may act on any of them. */
export function forkNoteOtherInputOnEveryDevice(now = Date.now()): void {
  for (const serial of lastInputs.keys()) {
    lastInputs.set(serial, { by: 'other', at: now })
  }
}

/** True when the device's last input was a person's, within the copy window. */
export function forkPersonCopyAllowed(serial: string, now = Date.now()): boolean {
  const last = lastInputs.get(serial)
  return last?.by === 'person' && now - last.at <= PERSON_COPY_WINDOW_MS
}

export function forkForgetDeviceInput(serial: string): void {
  lastInputs.delete(serial)
}
