// @vitest-environment happy-dom
// Fork BAD-925: Run on an owner step runs once per click and shows whether the command finished.

import { act, cleanup, fireEvent, render as renderBare, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { dispatchTerminalCommandFinishedEvent } from '@/lib/terminal/output/terminal-command-finished-event'
import { makePaneKey } from '#shared/workspace-layout/stable-pane-id'
import { botItemStepsFromEvents } from '../../../../../shared/bots/bot-item-steps'
import type { BotStepTerminal } from '../../../fork/bot-owner-steps/use-bot-step-terminal'
import { BotItemSteps } from './BotItemSteps'

const LEAF = '11111111-1111-4111-8111-111111111111'

afterEach(cleanup)

const view = botItemStepsFromEvents(
  {
    id: 1,
    data: {
      steps: [
        { title: 'Build it', command: 'make build', host: 'studio' },
        { title: 'Say this in chat', text: 'hello there', host: 'studio' }
      ]
    }
  },
  [],
  'e1'
)!

function renderSteps(terminal: BotStepTerminal, current = view): void {
  renderBare(
    <BotItemSteps
      view={current}
      onMark={() => Promise.resolve(true)}
      terminalFor={() => terminal}
    />,
    { wrapper: TooltipProvider }
  )
}

it('runs once on a double click, then shows exit 0 when that terminal finishes', () => {
  const run = vi.fn(() => ({ tabId: 'tab-1' }))
  renderSteps({ canOpen: true, open: vi.fn(() => ({ tabId: 'o' })), run })
  const button = screen.getByRole('button', { name: 'Run' })
  fireEvent.click(button)
  fireEvent.click(button)
  expect(run).toHaveBeenCalledTimes(1)
  expect(screen.getByRole('status').textContent).toBe('Run: still running')
  expect((screen.getByRole('button', { name: 'Run' }) as HTMLButtonElement).disabled).toBe(true)

  act(() => dispatchTerminalCommandFinishedEvent('wt-1', 0, makePaneKey('other-tab', LEAF)))
  expect(screen.getByRole('status').textContent).toBe('Run: still running')
  act(() => dispatchTerminalCommandFinishedEvent('wt-1', 0, makePaneKey('tab-1', LEAF)))
  expect(screen.getByRole('status').textContent).toBe('Run: exit 0')
  expect((screen.getByRole('button', { name: 'Run' }) as HTMLButtonElement).disabled).toBe(false)
})

it('shows the exit number, and ran when the shell gave none', () => {
  renderSteps({
    canOpen: true,
    open: vi.fn(() => ({ tabId: 'o' })),
    run: () => ({ tabId: 'tab-2' })
  })
  fireEvent.click(screen.getByRole('button', { name: 'Run' }))
  act(() => dispatchTerminalCommandFinishedEvent('wt-1', 3, makePaneKey('tab-2', LEAF)))
  expect(screen.getByRole('status').textContent).toBe('Run: exit 3')
  fireEvent.click(screen.getByRole('button', { name: 'Run' }))
  act(() => dispatchTerminalCommandFinishedEvent('wt-1', null, makePaneKey('tab-2', LEAF)))
  expect(screen.getByRole('status').textContent).toBe('Run: ran')
})

it('a run that opens no terminal says why and can be clicked again', () => {
  const run = vi.fn(() => ({ error: 'No terminal opened.' }))
  renderSteps({ canOpen: true, open: vi.fn(() => ({ tabId: 'o' })), run })
  fireEvent.click(screen.getByRole('button', { name: 'Run' }))
  fireEvent.click(screen.getByRole('button', { name: 'Run' }))
  expect(run).toHaveBeenCalledTimes(2)
  expect(screen.getByRole('alert').textContent).toBe('No terminal opened.')
  expect(screen.queryByText(/still running/)).toBeNull()
})

it('gives a text step no Run, and leaves Open in terminal typing only', () => {
  const open = vi.fn(() => ({ tabId: 'o' }))
  const run = vi.fn(() => ({ tabId: 'tab-3' }))
  const textOnly = botItemStepsFromEvents(
    { id: 1, data: { steps: [{ title: 'Say this', text: 'hello there' }] } },
    [],
    'e1'
  )!
  renderSteps({ canOpen: true, open, run }, textOnly)
  expect(screen.queryByRole('button', { name: 'Run' })).toBeNull()
  cleanup()
  renderSteps({ canOpen: true, open, run })
  fireEvent.click(screen.getByRole('button', { name: 'Open in terminal' }))
  expect(open).toHaveBeenCalledTimes(1)
  expect(run).not.toHaveBeenCalled()
})
