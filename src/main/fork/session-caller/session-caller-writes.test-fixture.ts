// BAD-1132: the two bots' chats and what each write does, for session-caller-process.test.ts.
import { testOrcaSessionId } from '../../../shared/agent-session/identity/orca-session-address-test-fixture'

export const WREN = testOrcaSessionId('8b3c4d5e-6f70-4b8c-9dae-1f2a3b4c5d6e')
export const FINCH = testOrcaSessionId('7e3b9d15-2c4a-4f86-a0b1-5c9e2d7f3b64')

export const post = {
  source: 'slack',
  verb: 'post',
  ref: 'slack:T1:C1',
  args: { text: 'Hi.', postId: 'p1' }
}

/** Each write as Finch, and what it does when it is taken. */
export const WRITES = {
  'connector.act': { params: { sessionId: FINCH, ...post }, effect: 'post as bot-finch' },
  'connector.reply': {
    params: { sessionId: FINCH, replyId: 'r1', text: 'Done.' },
    effect: 'reply: Done.'
  },
  'connector.postOwner': {
    params: { callerSessionId: FINCH, postId: 'p2', text: 'Done.' },
    effect: 'owner post as bot-finch'
  },
  'automation.create': {
    params: {
      name: 'Garden',
      prompt: 'Water the plants.',
      agentId: 'codex',
      bot: { botId: 'bot-finch', runsIn: 'new', resultsTo: 'chat' },
      workspaceMode: 'existing',
      rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0',
      dtstart: 1
    },
    effect: 'automation Garden'
  },
  // The owner's deputy is Finch: the grant is what the caller would borrow.
  'fork.deputy.act': {
    params: {
      action: 'automation.create',
      params: {
        name: 'Orchard',
        prompt: 'Water the trees.',
        agentId: 'codex',
        bot: { botId: 'bot-wren', runsIn: 'new', resultsTo: 'chat' },
        workspaceMode: 'existing',
        rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0',
        dtstart: 1
      }
    },
    effect: 'automation Orchard'
  }
} as const
