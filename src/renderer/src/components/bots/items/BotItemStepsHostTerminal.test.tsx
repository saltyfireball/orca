// @vitest-environment happy-dom
// Fork BAD-1069: terminals in a paired server's workspace are the server's. Open in terminal (type, no
// Enter), quick commands and chat Run made a tab here that the server's next tab list dropped with its
// paste; and a command that ended before its pane here attached left its step at "still running". Rendered
// through the panel and the real quick command path with the real store; only the server is a stub.

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { runQuickCommandInNewTab } from '@/lib/terminal/quick-commands/run-quick-command-in-new-tab'
import { noteHostTerminalSideEffects } from '@/fork/host-terminal-command/host-terminal-command-finish'
import { webTerminalMirroredTabId } from '@/runtime/hosted-terminals/placement/web-session-terminal-placement'
import { toRemoteRuntimePtyId } from '../../../../../shared/remote-runtime/remote-runtime-pty-id'
import { botItemStepsFromEvents } from '../../../../../shared/bots/bot-item-steps'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotItem } from '../../../../../shared/bots/items/bot-items'
import type { CreateWebRuntimeSessionTerminalArgs } from '@/runtime/hosted-terminals/creation/terminal-create-contracts'
import { BotItemStepsPanel } from './BotItemStepsPanel'

vi.mock('sonner', () => ({ toast: { error: vi.fn() } }))

// The stub server terminal. Its shell prints a banner, then a prompt; text sent before the prompt is
// steady is lost, as a shell still starting up may drop it.
const server = {
  creates: [] as CreateWebRuntimeSessionTerminalArgs[],
  screens: [] as string[][],
  reads: 0,
  sent: [] as { text: string; lost: boolean }[]
}
const HOST_TAB = 'tab-77'
const MIRRORED_TAB = webTerminalMirroredTabId(HOST_TAB)

vi.mock('@/runtime/hosted-terminals/creation/web-runtime-terminal-creation', () => ({
  createWebRuntimeSessionTerminal: async (args: CreateWebRuntimeSessionTerminalArgs) => {
    server.creates.push(args)
    // The server's tab list names the new terminal's handle here.
    useAppStore.setState({
      ptyIdsByTabId: {
        ...useAppStore.getState().ptyIdsByTabId,
        [MIRRORED_TAB]: [toRemoteRuntimePtyId('term-5', args.environmentId)]
      }
    })
    return { status: 'created', mirroredTabId: MIRRORED_TAB }
  }
}))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: async (
    target: { environmentId: string },
    method: string,
    params: { terminal: string; text?: string; enter?: unknown }
  ) => {
    expect(target.environmentId).toBe('env-pier')
    expect(params.terminal).toBe('term-5')
    const screenNow = server.screens[Math.min(server.reads, server.screens.length - 1)]
    if (method === 'terminal.read') {
      server.reads += 1
      return { terminal: { tail: screenNow } }
    }
    if (method === 'terminal.send') {
      expect(params.enter).toBeUndefined()
      server.sent.push({ text: params.text ?? '', lost: server.reads < server.screens.length - 1 })
      return { send: { handle: params.terminal, accepted: true, bytesWritten: 1 } }
    }
    throw new Error(`unexpected ${method}`)
  }
}))

const command = 'cd ~/proj/tools && node report.mjs | sort -u'
const steps = botItemStepsFromEvents(
  { id: 1, data: { steps: [{ title: 'Make the report', command }] } },
  [],
  'e1'
)!
const bot = { id: 'bot-r', folderWorkspaceId: 'bot-r-ws' } as unknown as Bot
const item = { id: 'i1', steps } as unknown as BotItem

beforeEach(() => {
  server.creates = []
  server.reads = 0
  server.sent = []
  server.screens = [[], ['loading tools...'], ['loading tools...', 'pier ~ %']]
  useAppStore.setState({
    settings: { forkBotOwnerStepsOpenInTerminal: true } as never,
    folderWorkspaces: [
      makeFolderWorkspace({ id: 'bot-r-ws', executionHostId: 'runtime:env-pier' } as never)
    ],
    activeView: 'bots' as never,
    activeWorktreeId: null,
    unifiedTabsByWorktree: {},
    tabsByWorktree: {},
    pendingStartupByTabId: {},
    ptyIdsByTabId: {}
  } as never)
})
afterEach(cleanup)

function renderPanel(): void {
  render(<BotItemStepsPanel bot={bot} item={item} />, { wrapper: TooltipProvider })
}

function noLocalTabs(): void {
  expect(Object.values(useAppStore.getState().pendingStartupByTabId)).toEqual([])
  expect(Object.values(useAppStore.getState().tabsByWorktree).flat()).toEqual([])
}

function runStatus(): string {
  return document.querySelector('[data-bot-item-step-run]')?.textContent ?? ''
}

it('Open in terminal opens the server terminal and types the command once its prompt is up, with no Enter', async () => {
  renderPanel()
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Open in terminal' }))
  })
  noLocalTabs()
  expect(server.creates).toHaveLength(1)
  expect(server.creates[0]).toMatchObject({
    worktreeId: 'folder:bot-r-ws',
    environmentId: 'env-pier',
    activate: true
  })
  // The server must not run it: no command goes with the create.
  expect(server.creates[0].command).toBeUndefined()
  await waitFor(() => expect(server.sent).toHaveLength(1), { timeout: 5_000 })
  expect(server.sent).toEqual([{ text: command, lost: false }])
  await waitFor(() =>
    expect(screen.getByText('Opened a terminal with the command typed in.')).toBeTruthy()
  )
})

it('reads the end from the server when the command finished before its pane here attached', async () => {
  renderPanel()
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Run' }))
  })
  expect(runStatus()).toContain('still running')
  // Facts for another tab, and title-only replays, change nothing.
  act(() =>
    noteHostTerminalSideEffects({
      ptyId: 'term-9',
      seq: 1,
      tabId: 'tab-other',
      facts: [{ kind: 'command-finished', exitCode: 1 }]
    })
  )
  expect(runStatus()).toContain('still running')
  act(() =>
    noteHostTerminalSideEffects({
      ptyId: 'term-5',
      seq: 2,
      tabId: `${HOST_TAB}::leaf-1`,
      facts: [{ kind: 'command-finished', exitCode: 3 }]
    })
  )
  expect(runStatus()).toBe('Run: exit 3')
})

it('runs an upstream quick command in a server workspace through the server, flattened, in its pane', async () => {
  const result = runQuickCommandInNewTab({
    command: {
      id: 'qc-build',
      label: 'Build',
      action: 'terminal-command',
      command: 'npm ci\nnpm run build',
      appendEnter: true
    },
    worktreeId: 'folder:bot-r-ws',
    executionHostId: 'runtime:env-pier',
    groupId: 'group-2'
  })
  noLocalTabs()
  expect(typeof result === 'object' && 'host' in result).toBe(true)
  await act(async () => {
    await (result as { host: Promise<unknown> }).host
  })
  expect(server.creates).toEqual([
    expect.objectContaining({
      worktreeId: 'folder:bot-r-ws',
      environmentId: 'env-pier',
      targetGroupId: 'group-2',
      command: 'npm ci; npm run build',
      startupCommandDelivery: 'shell-ready',
      activate: true
    })
  ])
  expect(server.sent).toEqual([])
})
