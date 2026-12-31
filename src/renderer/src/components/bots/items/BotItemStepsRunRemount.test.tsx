// @vitest-environment happy-dom
// Fork BAD-1068: Run brings the terminal forward, which closes the item panel. The step's run status lived
// in the panel, so going back to the item showed no Run line at all. Rendered through the panel with the
// real store and step terminal path; only the server is a stub. The panel unmounts after Run, the command
// ends (or not) while it is gone, and the remounted step reads the outcome.

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { dispatchTerminalCommandFinishedEvent } from '@/lib/terminal/output/terminal-command-finished-event'
import { makePaneKey } from '#shared/workspace-layout/stable-pane-id'
import { noteHostTerminalSideEffects } from '@/fork/host-terminal-command/host-terminal-command-finish'
import { webTerminalMirroredTabId } from '@/runtime/hosted-terminals/placement/web-session-terminal-placement'
import { botItemStepsFromEvents } from '../../../../../shared/bots/bot-item-steps'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotItem } from '../../../../../shared/bots/items/bot-items'
import type { CreateWebRuntimeSessionTerminalArgs } from '@/runtime/hosted-terminals/creation/terminal-create-contracts'
import { BotItemStepsPanel } from './BotItemStepsPanel'

const LEAF = '11111111-1111-4111-8111-111111111111'

vi.mock('sonner', () => ({ toast: { error: vi.fn() } }))
// Main owns the layout: it takes the local Run's new tab, as it would in the app.
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', async (importOriginal) =>
  (
    await import('@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture')
  ).runtimeRpcClientWithLayoutApply(await importOriginal())
)

const HOST_TAB = 'tab-41'
const MIRRORED_TAB = webTerminalMirroredTabId(HOST_TAB)
const server = { creates: [] as CreateWebRuntimeSessionTerminalArgs[] }
vi.mock('@/runtime/hosted-terminals/creation/web-runtime-terminal-creation', () => ({
  createWebRuntimeSessionTerminal: async (args: CreateWebRuntimeSessionTerminalArgs) => {
    server.creates.push(args)
    return { status: 'created', mirroredTabId: MIRRORED_TAB }
  }
}))

const command = 'cd ~/proj/tools && node report.mjs'
let item: BotItem
let nextItem = 0
const remoteBot = { id: 'bot-r', folderWorkspaceId: 'bot-r-ws' } as unknown as Bot
const localBot = { id: 'bot-l', folderWorkspaceId: 'bot-l-ws' } as unknown as Bot

beforeEach(() => {
  server.creates = []
  // A fresh item per test: the run store outlives the panel by design.
  nextItem += 1
  item = {
    uid: `i${nextItem}`,
    steps: botItemStepsFromEvents(
      { id: 1, data: { steps: [{ title: 'Make the report', command }] } },
      [],
      'e1'
    )!
  } as unknown as BotItem
  useAppStore.setState({
    settings: { forkBotOwnerStepsOpenInTerminal: true } as never,
    folderWorkspaces: [
      makeFolderWorkspace({ id: 'bot-r-ws', executionHostId: 'runtime:env-pier' } as never),
      makeFolderWorkspace({ id: 'bot-l-ws', executionHostId: 'local' })
    ],
    activeView: 'bots' as never,
    activeWorktreeId: null,
    unifiedTabsByWorktree: {},
    tabsByWorktree: {},
    pendingStartupByTabId: {}
  } as never)
})
afterEach(cleanup)

function renderPanel(bot: Bot): void {
  render(<BotItemStepsPanel bot={bot} item={item} />, { wrapper: TooltipProvider })
}

async function runThenLeave(bot: Bot): Promise<void> {
  renderPanel(bot)
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Run' }))
  })
  expect(useAppStore.getState().activeView).toBe('terminal')
  // The terminal replaced the sidebar: the item panel is gone.
  cleanup()
  expect(document.querySelector('[data-bot-item-step]')).toBeNull()
}

function runStatus(): string {
  return document.querySelector('[data-bot-item-step-run]')?.textContent ?? ''
}

it('a server step that ends while the panel is closed reads exit N on return', async () => {
  await runThenLeave(remoteBot)
  expect(server.creates).toHaveLength(1)
  act(() =>
    noteHostTerminalSideEffects({
      ptyId: 'term-3',
      seq: 1,
      tabId: `${HOST_TAB}::leaf-1`,
      facts: [{ kind: 'command-finished', exitCode: 0 }]
    })
  )
  renderPanel(remoteBot)
  expect(runStatus()).toBe('Run: exit 0')
  expect((screen.getByRole('button', { name: 'Run' }) as HTMLButtonElement).disabled).toBe(false)
})

it('a server step still running on return says so, keeps Run off, and takes the end later', async () => {
  await runThenLeave(remoteBot)
  renderPanel(remoteBot)
  expect(runStatus()).toContain('still running')
  const button = screen.getByRole('button', { name: 'Run' }) as HTMLButtonElement
  expect(button.disabled).toBe(true)
  act(() =>
    dispatchTerminalCommandFinishedEvent('folder:bot-r-ws', 4, makePaneKey(MIRRORED_TAB, LEAF))
  )
  expect(runStatus()).toBe('Run: exit 4')
})

it('a step on this computer that ends while the panel is closed reads exit N on return', async () => {
  await runThenLeave(localBot)
  const tabs = Object.values(useAppStore.getState().tabsByWorktree).flat()
  expect(tabs).toHaveLength(1)
  act(() =>
    dispatchTerminalCommandFinishedEvent('folder:bot-l-ws', 2, makePaneKey(tabs[0].id, LEAF))
  )
  renderPanel(localBot)
  expect(runStatus()).toBe('Run: exit 2')
})

it("a run whose terminal closed before its end says the exit status can't be read", async () => {
  await runThenLeave(localBot)
  act(() => useAppStore.setState({ tabsByWorktree: {} } as never))
  renderPanel(localBot)
  expect(runStatus()).toContain("can't read its exit status")
  expect((screen.getByRole('button', { name: 'Run' }) as HTMLButtonElement).disabled).toBe(false)
})
