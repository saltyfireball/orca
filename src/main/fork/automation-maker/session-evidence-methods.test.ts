// BAD-1542 guard: every method the host verifies a calling session for (SESSION_CALLER_METHODS)
// must carry that session from the CLI (SESSION_EVIDENCE_METHODS, read through the real
// OrchestrationRequestEvidence). A method on the host list that the CLI does not send arrives with
// only the params' claimed chat, so an agent's own chat reads as an unproven one and is refused
// (automation.delete and automation.runNow drifted that way).
import { describe, expect, it } from 'vitest'
import { OrchestrationRequestEvidence } from '../../../cli/orchestration/identity/orchestration-compatibility-envelope'
import { SESSION_CALLER_METHODS } from '../../runtime/rpc/orchestration/callers/orchestration-session-caller'

const CHAT = '44444444-4444-4444-8444-444444444444'

describe("the CLI's session evidence and the host's session check", () => {
  it('sends the local chat with every method the host verifies a session for', () => {
    const evidence = new OrchestrationRequestEvidence({ ORCA_AGENT_SESSION_ID: CHAT })
    const missing = [...SESSION_CALLER_METHODS].filter(
      (method) =>
        evidence.envelopeFor(method, { remote: false, mutation: true, requestId: undefined })
          .orchestrationCompatibilityEvidence?.agentSessionId !== CHAT
    )
    expect(missing).toEqual([])
    expect(SESSION_CALLER_METHODS.has('automation.delete')).toBe(true)
    expect(SESSION_CALLER_METHODS.has('automation.runNow')).toBe(true)
  })
})
