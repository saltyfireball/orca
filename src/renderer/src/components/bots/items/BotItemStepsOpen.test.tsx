// @vitest-environment happy-dom
// Fork BAD-944: Run and Open in terminal on an item's steps bring the bot's workspace forward and open
// the terminal there (it used to open in a workspace nobody was looking at), and say so when nothing opens.
// Rendered through the panel with the real store and the real terminal open path.

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { botItemStepsFromEvents } from '../../../../../shared/bots/bot-item-steps'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotItem } from '../../../../../shared/bots/items/bot-items'
import { BotItemStepsPanel } from './BotItemStepsPanel'

vi.mock('sonner', () => ({ toast: { error: vi.fn() } }))

const steps = botItemStepsFromEvents(
  { id: 1, data: { steps: [{ title: 'Tidy up', command: 'echo tidy' }] } },
  [],
  'e1'
)!
const bot = { id: 'bot-b', folderWorkspaceId: 'bot-b-ws' } as unknown as Bot
const item = { id: 'i1', steps } as unknown as BotItem

function renderPanel(): void {
  render(<BotItemStepsPanel bot={bot} item={item} />, {
    wrapper: TooltipProvider
  })
}

beforeEach(() => {
  useAppStore.setState({
    settings: { forkBotOwnerStepsOpenInTerminal: true } as never,
    folderWorkspaces: [makeFolderWorkspace({ id: 'bot-b-ws', executionHostId: 'local' })],
    activeView: 'bots' as never,
    activeWorktreeId: null,
    unifiedTabsByWorktree: {},
    tabsByWorktree: {},
    pendingStartupByTabId: {}
  } as never)
})
afterEach(cleanup)

function startups(): { command: string; typeOnly?: boolean; delivery?: string }[] {
  return Object.values(useAppStore.getState().pendingStartupByTabId) as never
}

function terminalCount(): number {
  return Object.values(useAppStore.getState().tabsByWorktree ?? {}).flat().length
}

it('Run opens the terminal in the bot workspace and shows it, not behind the Bots page', () => {
  renderPanel()
  fireEvent.click(screen.getByRole('button', { name: 'Run' }))
  const state = useAppStore.getState()
  expect(state.activeView).toBe('terminal')
  expect(state.activeWorktreeId).toBe('folder:bot-b-ws')
  expect(startups()).toEqual([{ command: 'echo tidy', delivery: 'terminal-paste' }])
  expect(terminalCount()).toBe(1)
})

it('Open in terminal does the same, typing without Enter, and says it opened', () => {
  renderPanel()
  fireEvent.click(screen.getByRole('button', { name: 'Open in terminal' }))
  expect(useAppStore.getState().activeView).toBe('terminal')
  expect(startups()).toEqual([{ command: 'echo tidy', delivery: 'terminal-paste', typeOnly: true }])
  expect(document.querySelector('[data-bot-item-step-launch]')?.textContent).toContain(
    'Opened a terminal'
  )
})

it('a bot workspace that is gone gives a plain error, and no terminal', () => {
  useAppStore.setState({ folderWorkspaces: [] } as never)
  renderPanel()
  fireEvent.click(screen.getByRole('button', { name: 'Run' }))
  expect(screen.getByRole('alert').textContent).toContain('workspace for this step is gone')
  expect(useAppStore.getState().activeView).toBe('bots')
  fireEvent.click(screen.getByRole('button', { name: 'Open in terminal' }))
  expect(screen.getAllByRole('alert').length).toBeGreaterThan(0)
  expect(terminalCount()).toBe(0)
})
