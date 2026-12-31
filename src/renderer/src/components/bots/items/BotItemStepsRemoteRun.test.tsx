// @vitest-environment happy-dom
// Fork BAD-1068: Run on a step whose workspace is on a paired server. A tab made here was dropped at the
// server's next tab list with the command it was to paste, so nothing ran. Run now asks the server for
// the terminal with the command; the server types it once its shell is ready. Rendered through the panel
// with the real store and step terminal path; only the server is a stub, with a shell that is ready late.

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { dispatchTerminalCommandFinishedEvent } from '@/lib/terminal/output/terminal-command-finished-event'
import { makePaneKey } from '#shared/workspace-layout/stable-pane-id'
import { botItemStepsFromEvents } from '../../../../../shared/bots/bot-item-steps'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotItem } from '../../../../../shared/bots/items/bot-items'
import type { CreateWebRuntimeSessionTerminalArgs } from '@/runtime/hosted-terminals/creation/terminal-create-contracts'
import { BotItemStepsPanel } from './BotItemStepsPanel'

const LEAF = '11111111-1111-4111-8111-111111111111'

vi.mock('sonner', () => ({ toast: { error: vi.fn() } }))

// The stub server: its shell is not ready when the terminal is made. Input written before then is lost,
// as a real shell starting up drops it; a command asked for with shell-ready delivery waits for it.
const server = {
  creates: [] as CreateWebRuntimeSessionTerminalArgs[],
  typed: [] as string[],
  answer: { status: 'created', mirroredTabId: 'web-terminal-t9' } as Record<string, unknown>,
  markReady: (): void => {}
}
vi.mock('@/runtime/hosted-terminals/creation/web-runtime-terminal-creation', () => ({
  createWebRuntimeSessionTerminal: async (args: CreateWebRuntimeSessionTerminalArgs) => {
    server.creates.push(args)
    // Any other delivery writes at once, into the shell that is not ready: lost.
    server.markReady = () => {
      if (args.command && args.startupCommandDelivery === 'shell-ready') {
        server.typed.push(`${args.command}\r`)
      }
    }
    return server.answer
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
  server.typed = []
  server.answer = { status: 'created', mirroredTabId: 'web-terminal-t9' }
  useAppStore.setState({
    settings: { forkBotOwnerStepsOpenInTerminal: true } as never,
    folderWorkspaces: [
      makeFolderWorkspace({ id: 'bot-r-ws', executionHostId: 'runtime:env-pier' } as never)
    ],
    activeView: 'bots' as never,
    activeWorktreeId: null,
    unifiedTabsByWorktree: {},
    tabsByWorktree: {},
    pendingStartupByTabId: {}
  } as never)
})
afterEach(cleanup)

function renderPanel(): void {
  render(<BotItemStepsPanel bot={bot} item={item} />, { wrapper: TooltipProvider })
}

async function clickRun(): Promise<void> {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Run' }))
  })
}

function runStatus(): string {
  return document.querySelector('[data-bot-item-step-run]')?.textContent ?? ''
}

it('asks the server for the terminal, types once when its shell is ready, and shows the exit status', async () => {
  renderPanel()
  await clickRun()
  // No tab is made here for the server's tab list to drop.
  expect(Object.values(useAppStore.getState().pendingStartupByTabId)).toEqual([])
  expect(Object.values(useAppStore.getState().tabsByWorktree).flat()).toEqual([])
  expect(server.creates).toHaveLength(1)
  expect(server.creates[0]).toMatchObject({
    worktreeId: 'folder:bot-r-ws',
    environmentId: 'env-pier',
    command,
    startupCommandDelivery: 'shell-ready',
    activate: true
  })
  expect(useAppStore.getState().activeView).toBe('terminal')
  expect(server.typed).toEqual([])
  act(() => server.markReady())
  expect(server.typed).toEqual([`${command}\r`])
  expect(runStatus()).toContain('still running')
  expect(runStatus()).toContain("once that computer's shell reports it")

  fireEvent.click(screen.getByRole('button', { name: 'Run' }))
  expect(server.creates).toHaveLength(1)
  act(() =>
    dispatchTerminalCommandFinishedEvent('folder:bot-r-ws', 2, makePaneKey('web-terminal-t9', LEAF))
  )
  expect(runStatus()).toBe('Run: exit 2')
})

it('keeps an end that arrives before the server answers', async () => {
  let answer: (value: Record<string, unknown>) => void = () => {}
  server.answer = new Promise((resolve) => {
    answer = resolve
  }) as never
  renderPanel()
  fireEvent.click(screen.getByRole('button', { name: 'Run' }))
  expect(runStatus()).toBe('Run: opening the terminal on that computer')
  expect((screen.getByRole('button', { name: 'Run' }) as HTMLButtonElement).disabled).toBe(true)
  act(() =>
    dispatchTerminalCommandFinishedEvent('folder:bot-r-ws', 0, makePaneKey('web-terminal-t9', LEAF))
  )
  await act(async () => answer({ status: 'created', mirroredTabId: 'web-terminal-t9' }))
  expect(runStatus()).toBe('Run: exit 0')
})

it('says the exit status cannot be read when the server names no tab, and shows a refusal', async () => {
  server.answer = { status: 'created' }
  renderPanel()
  await clickRun()
  expect(runStatus()).toContain("can't read its exit status")
  expect((screen.getByRole('button', { name: 'Run' }) as HTMLButtonElement).disabled).toBe(false)

  server.answer = { status: 'failed', message: 'The server is offline.' }
  await clickRun()
  expect(screen.getByRole('alert').textContent).toBe(
    'No terminal opened on that computer: The server is offline.'
  )
  expect(runStatus()).toBe('')
})
