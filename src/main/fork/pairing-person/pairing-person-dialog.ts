// BAD-1374: the desktop app's question when an agent asks for a pairing link or a device approval,
// and (BAD-1393) to change one of the owner's controls.
// Don't allow is the default; the wait's end closes the box through its signal.
import type { MessageBoxOptions, MessageBoxReturnValue } from 'electron'
import {
  isPairingAccessAction,
  PAIRING_PERSON_ACTION_TEXT
} from '../../../shared/fork/pairing-person'
import type { PairingPersonAsk } from './pairing-person-gate'

type ShowMessageBox = (options: MessageBoxOptions) => Promise<MessageBoxReturnValue>

const ALLOW_BUTTON = 0
const REFUSE_BUTTON = 1

export async function askPairingPerson(
  showMessageBox: ShowMessageBox,
  ask: PairingPersonAsk,
  signal: AbortSignal
): Promise<boolean> {
  const access = isPairingAccessAction(ask.action)
  const { response } = await showMessageBox({
    type: 'warning',
    buttons: ['Allow', "Don't Allow"],
    defaultId: REFUSE_BUTTON,
    cancelId: REFUSE_BUTTON,
    noLink: true,
    signal,
    title: access ? 'An agent asks for access' : 'An agent asks to change your controls',
    message: `${ask.askedBy} asks for ${PAIRING_PERSON_ACTION_TEXT[ask.action]}.`,
    detail: access
      ? `${ask.detail}\n\nWhoever holds a pairing link, or a device you approve, can use this computer. Allow only what you asked for yourself.`
      : `${ask.detail}\n\nThis is one of the controls you keep over agents and devices. Allow only what you asked for yourself.`
  })
  return !signal.aborted && response === ALLOW_BUTTON
}
