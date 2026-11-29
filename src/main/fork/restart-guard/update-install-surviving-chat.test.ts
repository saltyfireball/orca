// BAD-1057: a chat mid-turn holds an update install even when chat survive would carry its provider
// over, while a plain quit still lets it through. The real guard machine and update wait, with the
// busy-chat reader wired as restart-guard.ts wires it; only the dialog and the clock are stand-ins.
import { describe, expect, it, vi } from 'vitest'
import type { AgentSessionStatusSummary } from '../../../shared/agent-session/agent-session-wire'
import { listBusyChatsFor } from './busy-chats'
import { RestartGuard, type RestartGuardChoice } from './restart-guard-machine'
import { createUpdateInstallWait } from './update-install-wait'

function summary(status: 'working' | 'idle'): AgentSessionStatusSummary {
  return {
    sessionId: 'sweep',
    workspaceId: 'repo-1::/Users/me/code/halibut',
    agent: 'claude',
    status,
    hostExecutionOwned: true,
    latestPrompt: 'Hourly sweep',
    updatedAt: 1
  }
}

function setup(choice: RestartGuardChoice) {
  let status: 'working' | 'idle' = 'working'
  const timers: (() => void)[] = []
  const ask = vi.fn(async () => choice)
  const guard: RestartGuard = new RestartGuard({
    // The chat's provider would be handed to its chat-survive broker at quit.
    readBusyChats: (kind) => listBusyChatsFor(kind, [summary(status)], () => true),
    askBeforeRestart: ask,
    askWhileWaiting: vi.fn(async () => 'keep' as const),
    bringForward: vi.fn(),
    quitApp: vi.fn(),
    schedule: (run) => {
      timers.push(run)
      return () => undefined
    },
    onProgress: () => undefined,
    now: () => 0,
    onError: vi.fn()
  })
  const updateWait = createUpdateInstallWait({
    send: vi.fn(),
    getGuard: () => guard,
    onError: vi.fn()
  })
  return {
    guard,
    updateWait,
    ask,
    finishTurn: () => {
      status = 'idle'
    },
    tick: () => timers.shift()?.()
  }
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('update install with a surviving chat mid-turn', () => {
  it('a user-clicked install asks, names the chat, and waits until the turn ends', async () => {
    const { updateWait, ask, finishTurn, tick } = setup('wait')
    const install = vi.fn()
    await updateWait.guardInstall(install)
    expect(ask).toHaveBeenCalledTimes(1)
    expect(ask).toHaveBeenCalledWith('update', [expect.objectContaining({ sessionId: 'sweep' })])
    expect(install).not.toHaveBeenCalled()
    tick()
    expect(install).not.toHaveBeenCalled()
    finishTurn()
    tick()
    await flush()
    expect(install).toHaveBeenCalledTimes(1)
  })

  it('an automatic install waits with no dialog and runs once the turn ends', async () => {
    const { guard, ask, finishTurn, tick } = setup('cancel')
    const install = vi.fn()
    expect(guard.whenIdle('update', install)).toBe('waiting')
    expect(ask).not.toHaveBeenCalled()
    finishTurn()
    tick()
    await flush()
    expect(install).toHaveBeenCalledTimes(1)
  })

  it('a plain quit still lets the surviving chat through without asking', async () => {
    const { guard, ask } = setup('cancel')
    expect(await guard.request('quit', vi.fn())).toBe('proceed')
    expect(ask).not.toHaveBeenCalled()
  })
})
