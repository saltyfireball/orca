// BAD-1471 (FORK.md "Where work happens"): a handoff to a bot on a paired computer is admitted there under
// its own message id, and that computer's `bots.request.outcome` names the chat it went to, which the
// "Handed to" row opens. Through the real peer-mail delivery and the real outcome method.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { ORCHESTRATION_CONTRACT_VERSION } from '../../../shared/orchestration/orchestration-runtime-capabilities'
import { createOrcaSessionId } from '../../../shared/agent-session/identity/orca-session-address'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import { ORCHESTRATION_METHODS } from '../../runtime/rpc/methods/orchestration/orchestration'
import { BOT_REQUEST_OUTCOME_METHOD } from '../../runtime/rpc/methods/bots/requests/request-outcome'
import {
  botChat,
  receiveBotHomeMail
} from '../../runtime/rpc/methods/orchestration/federation/sending-bot-turn.test-fixture'

const HOME = createOrcaSessionId(() => '44444444-4444-4444-8444-444444444444')

let dir: string
let db: OrchestrationDb
let runtime: OrcaRuntimeService

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'orca-handoff-chat-'))
  db = new OrchestrationDb(join(dir, 'b.db'))
  runtime = new OrcaRuntimeService(null)
  runtime.parts.crew.setOrchestrationDb(db)
  receiveBotHomeMail(runtime, botChat('Pilot', HOME))
})

afterEach(() => {
  setStructuredAgentSessionHost(null)
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

const PEER = {
  authenticatedCallerFingerprint: 'fingerprint_server',
  pairedDeviceId: 'device_server',
  clientKind: 'runtime'
} as const

it('names the chat a handoff from a paired computer went to, under the id the card carries', async () => {
  const dispatcher = new RpcDispatcher({
    runtime,
    methods: [...ORCHESTRATION_METHODS, BOT_REQUEST_OUTCOME_METHOD]
  })
  const read = () =>
    dispatcher.dispatch(
      {
        id: 'read',
        authToken: 'window',
        method: 'bots.request.outcome',
        params: { messageId: 'msg_0a1b2c3d4e5f' }
      },
      { clientKind: 'runtime' }
    )
  // Before it is admitted here, there is no chat to open.
  await expect(read()).resolves.toMatchObject({ ok: true, result: { chatId: null } })
  const delivered = await dispatcher.dispatch(
    {
      id: 'deliver',
      authToken: 'a-device-token',
      method: 'orchestration.peerMailDeliver',
      params: {
        conversationId: 'peerconv_cccccccccccc',
        messageId: 'msg_0a1b2c3d4e5f',
        to: 'bot:Pilot',
        senderLabel: 'Planner on Server',
        subject: 'Build the export page',
        type: 'handoff',
        sender: { name: 'Planner', computer: 'Server' }
      },
      orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION
    },
    PEER
  )
  expect(delivered, JSON.stringify(delivered)).toMatchObject({ ok: true })
  await expect(read()).resolves.toMatchObject({ ok: true, result: { chatId: HOME } })
})
