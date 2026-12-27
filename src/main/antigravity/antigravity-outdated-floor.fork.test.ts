// BAD-1575: agy before 1.5.26 saved the MCP headers and tokens Orca hands it into conversations
// and forks. BAD-1440: before 1.5.24 its default and accept-edits modes read and wrote protected
// paths and skipped Ask rules and force_ask hooks. Every chat on an older agy says so at start.
import { tmpdir } from 'node:os'
import { describe, expect, it } from 'vitest'
import { ANTIGRAVITY_LAUNCH_SPEC } from './acp/antigravity-acp-launch-spec'
import { ANTIGRAVITY_ACP_DIALECT } from '../acp/acp-dialects/antigravity-dialect'
import { AGENT_SESSION_HOST_STATUS_COPY } from '../../shared/agent-session/view/agent-session-host-status-rows'
import { AcpStructuredOptions } from '../acp/options/acp-structured-options'
import { initializeAcpStructuredSession } from '../acp/session/start/acp-structured-handshake'
import { FakeAcpChild } from '../acp/process/testing/acp-scripted-connection.test-fixture'
import { AcpScriptedAgent } from '../acp/process/testing/acp-scripted-agent.test-support'
import type { AcpLaunchSpec } from '../acp/launch/acp-launch-contract'
import type { ProviderTimelineEvent } from '../native-chat/agent-session-timeline/provider-timeline-event'

/** Opens a new Antigravity chat against a scripted agy that reports `version`; returns the rows
 *  the start writes before the first turn. */
async function startRows(spec: AcpLaunchSpec, version: string): Promise<ProviderTimelineEvent[]> {
  const agent = new AcpScriptedAgent()
  agent.on('initialize', (frame) =>
    agent.reply(frame, {
      protocolVersion: 1,
      agentCapabilities: {},
      agentInfo: { name: 'agy', version }
    })
  )
  agent.on('session/new', (frame) =>
    agent.reply(frame, {
      sessionId: 'provider-session',
      models: {
        currentModelId: 'gemini-4-neon-high',
        availableModels: [{ modelId: 'gemini-4-neon-high', name: 'Gemini 4 Neon' }]
      }
    })
  )
  const cwd = tmpdir()
  const connection = new FakeAcpChild({ command: 'agy', args: [], cwd, env: {} }, {}, agent)
  const applied: ProviderTimelineEvent[] = []
  const lane = {
    dispose: () => {},
    apply: (events: ProviderTimelineEvent[]) => applied.push(...events),
    retry: () => {},
    translator: { finishLoad: () => {}, contextModels: () => [] }
  }
  const start = {
    acquire: { identity: { sessionId: 'chat-1' }, fence: 1, permissionMode: 'own' },
    signal: new AbortController().signal,
    deps: { now: () => 42 },
    launch: { spec, cwd, env: {} },
    connection,
    options: new AcpStructuredOptions(),
    prompts: { withdrawAll: () => {} },
    child: { ended: false, closeRequested: false, journalClosed: null, connection, spec },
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

// The agy launch spec runs on agy's own login; its Orca-home twin runs on a saved key or gcloud.
const SPECS: [string, AcpLaunchSpec][] = [
  ['agy login', ANTIGRAVITY_LAUNCH_SPEC.hostBackend.spec],
  ...ANTIGRAVITY_LAUNCH_SPEC.hostBackend.otherSpecs.map((spec): [string, AcpLaunchSpec] => [
    'Orca home',
    spec
  ])
]

describe('Antigravity outdated floor', () => {
  it('is 1.5.26, the agy release that stopped saving MCP headers and tokens', () => {
    expect(ANTIGRAVITY_ACP_DIALECT.outdatedBelow).toEqual({
      version: '1.5.26',
      notice: 'antigravity-outdated'
    })
    for (const [, spec] of SPECS) {
      expect(spec.dialect.outdatedBelow).toEqual(ANTIGRAVITY_ACP_DIALECT.outdatedBelow)
    }
  })

  it('says what an older agy can touch without asking, and how to fix it', () => {
    const notice = AGENT_SESSION_HOST_STATUS_COPY['antigravity-outdated']
    expect(notice).toContain('older than 1.5.26')
    expect(notice).toContain('saves the MCP server headers and tokens Orca sends it')
    expect(notice).toContain('saved conversations and forks')
    expect(notice).toContain('before 1.5.24')
    expect(notice).toContain('protected files such as .env and .git without asking')
    expect(notice).toContain('Ask rules and force_ask hooks')
    expect(notice).toContain('Run "agy update"')
  })

  it.each(SPECS)('warns on agy 1.5.25 and older (%s)', async (_name, spec) => {
    for (const version of ['1.5.25', '1.5.24', '1.5.23', '1.5.15']) {
      const rows = await startRows(spec, version)
      expect(rows).toEqual([
        {
          type: 'item.update',
          item: `agent-outdated:${version}`,
          lossWarning: true,
          body: {
            kind: 'status',
            text: AGENT_SESSION_HOST_STATUS_COPY['antigravity-outdated'],
            presentation: 'antigravity-outdated',
            tone: 'warning'
          },
          join: { thread: 'provider-session' }
        }
      ])
    }
  })

  it.each(SPECS)('says nothing on agy 1.5.26 and newer (%s)', async (_name, spec) => {
    for (const version of ['1.5.26', '1.5.30', '1.6.0']) {
      expect(await startRows(spec, version)).toEqual([])
    }
  })
})
