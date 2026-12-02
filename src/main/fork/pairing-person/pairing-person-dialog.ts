// BAD-1374: the desktop app's question when an agent asks for a pairing link or a device approval.
// Don't allow is the default; the wait's end closes the box through its signal.
import type { MessageBoxOptions, MessageBoxReturnValue } from 'electron'
import { PAIRING_PERSON_ACTION_TEXT } from '../../../shared/fork/pairing-person'
import type { PairingPersonAsk } from './pairing-person-gate'

type ShowMessageBox = (options: MessageBoxOptions) => Promise<MessageBoxReturnValue>

const ALLOW_BUTTON = 0
const REFUSE_BUTTON = 1

export async function askPairingPerson(
  showMessageBox: ShowMessageBox,
  ask: PairingPersonAsk,
  signal: AbortSignal
): Promise<boolean> {
  const { response } = await showMessageBox({
    type: 'warning',
    buttons: ['Allow', "Don't Allow"],
    defaultId: REFUSE_BUTTON,
    cancelId: REFUSE_BUTTON,
    noLink: true,
    signal,
    title: 'An agent asks for access',
    message: `${ask.askedBy} asks for ${PAIRING_PERSON_ACTION_TEXT[ask.action]}.`,
    detail: `${ask.detail}\n\nWhoever holds a pairing link, or a device you approve, can use this computer. Allow only what you asked for yourself.`
  })
  return !signal.aborted && response === ALLOW_BUTTON
}
