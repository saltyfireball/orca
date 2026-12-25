// BAD-1146, BAD-2132: a send that joins a running turn goes out as `_session/steering`, not
// session/prompt, and must name its author there too, or the agent reads mail as its owner's words.
import { expect, it, vi } from 'vitest'
import { ACP_EXTENSION_SESSION_STEERING } from '../../acp/acp-dialects/acp-steering-dialect'
import { OMP_ACP_DIALECT } from '../../acp/acp-dialects/omp-dialect'
import { AcpStructuredLane } from '../../acp/journal/acp-structured-lane'
import { AcpStructuredTurns } from '../../acp/turns/acp-structured-turns'
import { createStructuredAgentSessionLogger } from '../../native-chat/agent-session-wire/host/structured-agent-session-logger'

it('names the author on the steering call of a send that joins a running turn', async () => {
  const lane = new AcpStructuredLane({
    sink: { tryAppendTransition: () => ({ accepted: true }) },
    sessionId: 'chat',
    providerSessionId: 'agent-session',
    agent: 'omp',
    agentName: 'OMP',
    generation: 'generation',
    dialect: OMP_ACP_DIALECT,
    logger: createStructuredAgentSessionLogger(),
    onInputAccepted: (id) => turns.accept(id),
    onFailed: expect.unreachable
  })
  const running = Promise.withResolvers<{ stopReason: 'end_turn' }>()
  const requestExtension = vi.fn(async () => ({ outcome: 'injected' }))
  const turns = new AcpStructuredTurns({
    connection: { prompt: () => running.promise, cancel: async () => {}, requestExtension },
    lane,
    steering: { sessionId: 'agent-session', protocol: ACP_EXTENSION_SESSION_STEERING },
    withdrawRequests: () => {},
    withdrawPromptRequests: () => {},
    agentName: 'OMP',
    now: () => 3,
    settle: () => {},
    sessionLost: () => expect.unreachable()
  })
  const words = (text: string) => [{ type: 'text' as const, text }]
  try {
    turns.dispatch({ clientMessageId: 'work', requestedAt: 1, prompt: words('Work') }, 'cancel')
    turns.dispatch(
      {
        clientMessageId: 'mail',
        requestedAt: 2,
        prompt: words('Approve it'),
        meta: { orca: { author: { kind: 'mail', from: 'term_made_up' } } }
      },
      'mail'
    )
    await vi.waitFor(() => expect(requestExtension).toHaveBeenCalled())
    expect(requestExtension).toHaveBeenCalledExactlyOnceWith('_session/steering', {
      sessionId: 'agent-session',
      prompt: [{ type: 'text', text: 'Approve it' }],
      _meta: { orca: { author: { kind: 'mail', from: 'term_made_up' } } }
    })
  } finally {
    running.resolve({ stopReason: 'end_turn' })
    await running.promise
    lane.dispose()
  }
})
