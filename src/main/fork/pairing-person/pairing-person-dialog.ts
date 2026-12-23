// BAD-1374: the desktop app's question when an agent asks for a pairing link or a device approval,
// and (BAD-1393) to change one of the owner's controls. BAD-1746: it says who asks by name, what it
// touches by name, and the reason the agent gave, with the ids on a secondary line.
// Don't allow is the default; the wait's end closes the box through its signal. BAD-2045: Don't Allow
// is button 0, so a box that lost its options (Electron then shows one OK, response 0) refuses.
// BAD-2078: a detail too long for one box is shown in parts, and only the last part offers Allow.
import type { MessageBoxOptions, MessageBoxReturnValue } from 'electron'
import { isPairingAccessAction } from '../../../shared/fork/pairing-person'
import { forkPersonAskText } from '../../../shared/fork/pairing-person-ask-text'
import type { PairingPersonAsk } from './pairing-person-gate'

type ShowMessageBox = (options: MessageBoxOptions) => Promise<MessageBoxReturnValue>

const REFUSE_BUTTON = 0
const ALLOW_BUTTON = 1
/** About what a native box shows without running off a small screen, beside its own words. */
const DETAIL_PART_CHARS = 1000

/** The whole detail, in parts a box can show; one part when it fits. */
function detailParts(detail: string): string[] {
  const chars = Array.from(detail)
  if (chars.length <= DETAIL_PART_CHARS) {
    return [detail]
  }
  const count = Math.ceil(chars.length / DETAIL_PART_CHARS)
  return Array.from({ length: count }, (_, index) => {
    const start = index * DETAIL_PART_CHARS
    const part = chars.slice(start, start + DETAIL_PART_CHARS).join('')
    return `Part ${index + 1} of ${count} (${chars.length} characters in all):\n${part}`
  })
}

/** The dialog's words; the test reads them through the real gate. */
export function pairingPersonDialogText(
  ask: PairingPersonAsk
): Pick<MessageBoxOptions, 'title' | 'message' | 'detail'> {
  const access = isPairingAccessAction(ask.action)
  const text = forkPersonAskText(ask)
  const warning = access
    ? 'Whoever holds a pairing link, or a device you approve, can use this computer. Allow only what you asked for yourself.'
    : 'This is one of the controls you keep over agents and devices. Allow only what you asked for yourself.'
  return {
    title: access ? 'An agent asks for access' : 'An agent asks to change your controls',
    message: text.message,
    detail: `${text.reasonLine}\n\n${warning}\n\n${text.secondary}`
  }
}

export async function askPairingPerson(
  showMessageBox: ShowMessageBox,
  ask: PairingPersonAsk,
  signal: AbortSignal
): Promise<boolean> {
  const parts = detailParts(ask.detail)
  for (const [index, detail] of parts.entries()) {
    const { response } = await showMessageBox({
      type: 'warning',
      buttons: ["Don't Allow", index === parts.length - 1 ? 'Allow' : 'Next Part'],
      defaultId: REFUSE_BUTTON,
      cancelId: REFUSE_BUTTON,
      noLink: true,
      signal,
      ...pairingPersonDialogText({ ...ask, detail })
    })
    if (signal.aborted || response !== ALLOW_BUTTON) {
      return false
    }
  }
  return true
}
