// The real agent guard engine over a chat's real journal, with the chat paused by the loop guard.
// Shared by the BAD-1390 and BAD-1439 tests: a person's turn lifts the pause, an agent's is stopped.
import { expect, vi } from 'vitest'
import { readAgentGuardSettings } from '../../../shared/fork/agent-guards'
import type { QueuedMessageTestRig } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { readChatJournalTailSettled } from '../chat-journal-tail'
import { newestUserMessageSource } from '../agent-guards/agent-guards-chat-calls'
import type { AgentGuardActPorts } from '../agent-guards/agent-guards-act'
import { AgentGuardEngine } from '../agent-guards/agent-guards-engine'

export async function loopPausedChat(current: QueuedMessageTestRig, chat: string) {
  const ports: AgentGuardActPorts = {
    chatInTurn: () => true,
    // The live port's read (BAD-1946): a turn start on a loaded machine can refuse one read.
    chatTail: async (id) => (await readChatJournalTailSettled(current.host, id)).items,
    warnChat: vi.fn(async () => 'sent' as const),
    stopChat: vi.fn(async () => true),
    warnTerminal: vi.fn(async () => 'sent' as const),
    stopTerminal: vi.fn(async () => true),
    retryStopTerminal: vi.fn(async () => 'stopped' as const)
  }
  let now = 1000
  const engine = new AgentGuardEngine({
    ports,
    records: new Map(),
    save: async () => {},
    now: () => now,
    settings: () => readAgentGuardSettings({ forkAgentGuardLoopRepeats: 3 }),
    spend: () => ({ totalUsd: null, isWorker: false }),
    notify: () => {},
    changed: () => {},
    startedAt: 500
  })
  const meta = { kind: 'chat' as const, agent: 'claude', title: 'Worker', worktreeId: 'wt' }
  for (let index = 0; index < 4; index += 1) {
    now += 10
    const call = { command: 'npm test' }
    await engine.observe(chat, meta, {
      tool: 'Bash',
      input: call,
      failed: true,
      error: 'Exit code 1',
      at: now
    })
  }
  expect(engine.isPaused(chat)).toBe(true)
  vi.mocked(ports.stopChat).mockClear()
  /** The turn the newest message started begins, as the usage ledger reports it. */
  const turnStarts = async (source: 'agent' | 'person') => {
    await vi.waitFor(async () =>
      expect(newestUserMessageSource(await ports.chatTail(chat))).toBe(source)
    )
    await engine.onTurn(chat, 'start')
  }
  return { engine, ports, turnStarts }
}
