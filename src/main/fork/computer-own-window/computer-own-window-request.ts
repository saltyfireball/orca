// BAD-1376 (FORK.md): the two fields the host sets on an action, copied into the Windows and Linux
// script bridge's request. Nothing else of the caller's params is read as the setting.
import {
  COMPUTER_ORCA_PID_PARAM,
  COMPUTER_ORCA_WINDOWS_ALLOWED_PARAM
} from '../../../shared/fork/computer-own-window'

export function orcaWindowRequestFields(params: Record<string, unknown>): {
  orcaWindowsAllowed: boolean
  orcaPid?: number
} {
  const pid = params[COMPUTER_ORCA_PID_PARAM]
  return {
    orcaWindowsAllowed: params[COMPUTER_ORCA_WINDOWS_ALLOWED_PARAM] === true,
    ...(typeof pid === 'number' && Number.isFinite(pid) ? { orcaPid: pid } : {})
  }
}
