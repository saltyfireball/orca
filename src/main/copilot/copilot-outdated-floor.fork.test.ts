// BAD-1481: copilot before 1.0.121 ran commands that create, change or delete Git branches and tags
// as read-only (no approval), took a plan-mode request for changes as approval to proceed, and let
// saved MCP tool approvals count as sampling approvals. Every Copilot chat on an older copilot says
// so when it starts. copilot reports its version at initialize (agentInfo.version).
import { tmpdir } from 'node:os'
import { describe, expect, it } from 'vitest'
import { COPILOT_LAUNCH_SPEC } from './copilot-acp-launch-spec'
import { COPILOT_ACP_DIALECT } from '../acp/acp-dialects/copilot-dialect'
import { AGENT_SESSION_HOST_STATUS_COPY } from '../../shared/agent-session/view/agent-session-host-status-rows'
import { AcpStructuredOptions } from '../acp/options/acp-structured-options'
import { initializeAcpStructuredSession } from '../acp/session/start/acp-structured-handshake'
import { FakeAcpChild } from '../acp/process/testing/acp-scripted-connection.test-fixture'
import { AcpScriptedAgent } from '../acp/process/testing/acp-scripted-agent.test-support'
import type { ProviderTimelineEvent } from '../native-chat/agent-session-timeline/provider-timeline-event'

/** Opens a new Copilot chat against a scripted copilot that reports `version` the way the real one
 *  does (`{ name: 'Copilot', title: 'Copilot', version }`); returns the rows the start writes. */
async function startRows(version: string): Promise<ProviderTimelineEvent[]> {
  const agent = new AcpScriptedAgent()
  agent.on('initialize', (frame) =>
    agent.reply(frame, {
      protocolVersion: 1,
      agentCapabilities: {},
      agentInfo: { name: 'Copilot', title: 'Copilot', version }
    })
  )
  agent.on('session/new', (frame) =>
    agent.reply(frame, {
      sessionId: 'provider-session',
      models: {
        currentModelId: 'example-model',
        availableModels: [{ modelId: 'example-model', name: 'Example Model' }]
      }
    })
  )
  const cwd = tmpdir()
  const connection = new FakeAcpChild({ command: 'copilot', args: [], cwd, env: {} }, {}, agent)
  const applied: ProviderTimelineEvent[] = []
  const lane = {
    dispose: () => {},
    apply: (events: ProviderTimelineEvent[]) => applied.push(...events),
    retry: () => {},
    onTurnOpened: () => {},
    translator: { finishLoad: () => {}, contextModels: () => [] }
  }
  const start = {
    acquire: { identity: { sessionId: 'chat-1' }, fence: 1, permissionMode: 'own' },
    signal: new AbortController().signal,
    deps: { now: () => 42 },
    launch: { spec: COPILOT_LAUNCH_SPEC, cwd, env: {} },
    connection,
    options: new AcpStructuredOptions(),
    prompts: { withdrawAll: () => {} },
    child: {
      ended: false,
      closeRequested: false,
      journalClosed: null,
      connection,
      spec: COPILOT_LAUNCH_SPEC
    },
    abandoned: () => false,
    lanes: { create: () => lane, clear: () => {}, finishLoad: () => null },
    onSettled: () => {},
    onSessionLost: () => {}
  }
  try {
    await initializeAcpStructuredSession(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a new-session handshake reads only the members above.
      start as unknown as Parameters<typeof initializeAcpStructuredSession>[0]
    )
    return applied
  } finally {
    agent.close()
  }
}

describe('Copilot outdated floor', () => {
  it('is 1.0.121, the copilot release that closed the three approval gaps', () => {
    expect(COPILOT_ACP_DIALECT.outdatedBelow).toEqual({
      version: '1.0.121',
      notice: 'copilot-outdated'
    })
    expect(COPILOT_LAUNCH_SPEC.dialect.outdatedBelow).toEqual(COPILOT_ACP_DIALECT.outdatedBelow)
  })

  it('says what an older copilot lets through, and how to fix it', () => {
    const notice = AGENT_SESSION_HOST_STATUS_COPY['copilot-outdated']
    expect(notice).toContain('older than 1.0.121')
    expect(notice).toContain('Git branches and tags without asking')
    expect(notice).toContain('plan mode')
    expect(notice).toContain('saved MCP tool approvals as approval for sampling')
    expect(notice).toContain('Run "copilot update"')
  })

  it('warns on copilot 1.0.120 and older', async () => {
    for (const version of ['1.0.120', '1.0.119', '1.0.88']) {
      expect(await startRows(version)).toEqual([
        {
          type: 'item.update',
          item: `agent-outdated:${version}`,
          lossWarning: true,
          body: {
            kind: 'status',
            text: AGENT_SESSION_HOST_STATUS_COPY['copilot-outdated'],
            presentation: 'copilot-outdated',
            tone: 'warning'
          },
          join: { thread: 'provider-session' }
        }
      ])
    }
  })

  it('says nothing on copilot 1.0.121 and newer', async () => {
    for (const version of ['1.0.121', '1.0.122', '1.1.0']) {
      expect(await startRows(version)).toEqual([])
    }
  })
})
