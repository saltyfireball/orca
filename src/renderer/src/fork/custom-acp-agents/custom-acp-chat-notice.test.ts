// @vitest-environment happy-dom
// BAD-2375 (FORK.md "Custom ACP agents"): a chat on a saved custom agent must not lose its message
// box to an install card. The real slot, notice and card over a stood-in host connection.
import { act, renderHook } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'
import type { ForkCustomAcpChatAgent } from '#shared/fork/custom-acp-agents/custom-acp-agents-wire'

const host = vi.hoisted((): { agent: unknown; asked: { method: string; params: unknown }[] } => ({
  agent: null,
  asked: []
}))
vi.mock('@/runtime/rpc/subscriptions/runtime-rpc-subscribe', () => ({
  subscribeRuntimeRpc: async (
    _target: unknown,
    _method: string,
    _params: unknown,
    handlers: { onEvent: (frame: unknown) => void }
  ) => {
    // An older host: it calls custom-acp's stand-in command missing.
    handlers.onEvent({
      type: 'availability',
      agents: ['custom-acp', 'gemini', 'crush'].map((agent) => ({
        agent,
        state: 'available',
        chatProgram: 'missing'
      }))
    })
    return { unsubscribe: () => {} }
  }
}))
// As the host answers for an agent Orca downloads nothing for.
vi.mock('@/runtime/hosts/installation/use-managed-runtime-install', () => ({
  useManagedRuntimeInstall: () => ({ kind: 'inactive' })
}))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', async (original) => ({
  ...(await original<object>()),
  callRuntimeRpc: async (_target: unknown, method: string, params: unknown) => {
    host.asked.push({ method, params })
    if (method !== 'fork.customAcpAgents.chatAgent') {
      throw new Error(`unexpected ${method}`)
    }
    return { agent: host.agent }
  }
}))

import { useNativeChatInstallSlot } from '@/components/native-chat/host-access/NativeChatInstallSlot'
import { nativeChatTerminalInstallCard } from '@/components/native-chat/host-access/native-chat-terminal-install-card'
import { dispatchTerminalCommandFinishedEvent } from '@/lib/terminal/output/terminal-command-finished-event'
import { useForkCustomAcpChatNotice } from './use-fork-custom-acp-chat-notice'

const target = { kind: 'local' as const }

async function slotOf(agent: string) {
  const view = renderHook(() =>
    useNativeChatInstallSlot(
      {
        target,
        agent,
        isVisible: true,
        sessionId: 'chat-1',
        worktreeId: 'wt',
        startFoundNone: false
      },
      'strip',
      false,
      null
    )
  )
  await act(async () => {})
  return view.result.current
}

async function notice(agent: string, running = false) {
  const view = renderHook(() =>
    useForkCustomAcpChatNotice({ target, agent, isVisible: true, sessionId: 'chat-1' }, running)
  )
  await act(async () => {})
  return view
}

beforeEach(() => {
  host.agent = null
  host.asked = []
})

it('leaves the message box of a stopped custom agent open, and keeps the install card of others', async () => {
  const custom = await slotOf('custom-acp')
  expect(custom.slot).toEqual({ kind: 'none' })
  expect(custom.sendBlockedReason).toBeNull()

  const gemini = await slotOf('gemini')
  expect(gemini.slot).toMatchObject({
    kind: 'terminalInstall',
    install: { card: { action: { kind: 'install', label: 'Install' } } }
  })
  expect(gemini.sendBlockedReason).toBe('Install Gemini to continue')
  // No install command, so its website.
  expect((await slotOf('crush')).slot).toMatchObject({
    install: { card: { action: { kind: 'website' } } }
  })
})

it('offers no Install for an agent with nothing to install from', () => {
  const card = nativeChatTerminalInstallCard({
    agent: 'Pebble',
    layout: 'strip',
    phase: null,
    installable: false,
    website: false,
    paired: false
  })
  expect(card.action?.kind).toBe('recheck')
  expect(card.detail).not.toContain('website')
})

it('names the saved agent that was removed or lost its program, and looks again after a command', async () => {
  const removed: ForkCustomAcpChatAgent = { name: 'pebble', problem: 'removed' }
  host.agent = removed
  const view = await notice('custom-acp')
  expect(host.asked).toEqual([
    { method: 'fork.customAcpAgents.chatAgent', params: { sessionId: 'chat-1' } }
  ])
  expect(view.result.current?.text).toContain('pebble is no longer saved')
  expect(view.result.current?.action?.label).toBe('Open Settings > Agents')

  host.agent = { name: 'pebble', problem: 'program-missing', command: '/opt/made-up/pebble' }
  await act(async () => dispatchTerminalCommandFinishedEvent('wt', 0, 'tab:leaf'))
  expect(view.result.current?.text).toContain('its program /opt/made-up/pebble was not found')

  host.agent = { name: 'pebble', problem: null }
  await act(async () => dispatchTerminalCommandFinishedEvent('wt', 0, 'tab:leaf'))
  expect(view.result.current).toBeNull()
})

it('asks nothing for another agent, or while the custom agent runs', async () => {
  await notice('gemini')
  await notice('custom-acp', true)
  expect(host.asked).toEqual([])
})
