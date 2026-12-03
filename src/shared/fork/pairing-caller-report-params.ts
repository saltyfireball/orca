// BAD-1393: the caller report fields (pairingCallerReport) of a params schema; an older host strips
// them. Kept out of pairing-person.ts, which the mobile page reaches (zod-page-imports.test.ts).
import { z } from 'zod'
import { PAIRING_AGENT_MARKER_MAX_LENGTH } from './pairing-person'

export function pairingCallerReportParams() {
  return {
    callerAgentMarker: z.string().min(1).max(PAIRING_AGENT_MARKER_MAX_LENGTH).optional(),
    callerTerminalHandle: z.string().min(1).max(256).optional()
  }
}
