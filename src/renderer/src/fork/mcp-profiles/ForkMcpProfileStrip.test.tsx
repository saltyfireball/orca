// @vitest-environment happy-dom
// BAD-1377: the chat's MCP profile strip names the servers of Orca's MCP list the profile left out.
import { cleanup, render, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ForkMcpChatInfo, ForkMcpLastLaunch } from '../../../../shared/fork/mcp-profiles'

vi.mock('../../store/index', () => {
  const state: { settings: Record<string, unknown> } = { settings: {} }
  return { useAppStore: { getState: () => state, subscribe: () => () => undefined } }
})

const { ForkMcpProfileStrip } = await import('./ForkMcpProfileStrip')

function chat(last: Omit<ForkMcpLastLaunch, 'at' | 'profile'>): ForkMcpChatInfo {
  return {
    sessionId: 'chat-1',
    provider: 'claude',
    kind: 'interactive',
    chosen: 'none',
    next: { profile: 'none', source: 'chat' },
    last: { at: 1, profile: 'none', ...last },
    changePending: false,
    supported: true
  }
}

function show(info: ForkMcpChatInfo) {
  Object.assign(window, {
    api: { forkMcpProfiles: { chat: vi.fn(async () => info), set: vi.fn() } }
  })
  return render(<ForkMcpProfileStrip sessionId="chat-1" />)
}

afterEach(() => cleanup())

describe('ForkMcpProfileStrip', () => {
  it("lists the host list's servers the profile left out", async () => {
    const view = show(chat({ applied: true, servers: [], hostDropped: ['wiki', 'tracker'] }))
    await waitFor(() =>
      expect(view.container.textContent).toContain("Left out from Orca's MCP list: wiki, tracker")
    )
    expect(view.container.firstElementChild?.getAttribute('title')).toBe(
      "Running with no MCP servers. Left out from Orca's MCP list: wiki, tracker"
    )
  })

  it('says nothing of the host list when the profile left none out', async () => {
    const view = show(chat({ applied: true, servers: ['wiki'] }))
    await waitFor(() => expect(view.container.textContent).toContain('MCP profile'))
    expect(view.container.textContent).not.toContain('Left out')
  })
})
