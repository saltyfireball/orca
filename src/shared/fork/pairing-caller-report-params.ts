// BAD-1393: the caller report fields (pairingCallerReport) of a params schema; an older host strips
// them. Kept out of pairing-person.ts, which the mobile page reaches (zod-page-imports.test.ts).
import * as z from 'zod'
import { PAIRING_AGENT_MARKER_MAX_LENGTH } from './pairing-person'
import { PAIRING_PERSON_REASON_WIRE_MAX_LENGTH } from './pairing-person-ask-text'

export function pairingCallerReportParams() {
  return {
    callerAgentMarker: z.string().min(1).max(PAIRING_AGENT_MARKER_MAX_LENGTH).optional(),
    callerTerminalHandle: z.string().min(1).max(256).optional(),
    // BAD-1746: the CLI's --reason; the host shows it capped and never weighs it.
    callerReason: z.string().max(PAIRING_PERSON_REASON_WIRE_MAX_LENGTH).optional()
  }
}
