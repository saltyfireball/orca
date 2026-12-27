// @vitest-environment happy-dom
// Fork BAD-944: a step naming this Mac by its own computer name (Machine name setting empty) and carrying
// quotes and "::" in its command has Run and Open in terminal enabled, for any bot's item; a computer Orca
// does not know leaves the buttons off with the reason in words under the step.
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { botItemStepsFromEvents } from '../../../../../shared/bots/bot-item-steps'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotItem } from '../../../../../shared/bots/items/bot-items'
import { BotItemStepsPanel } from './BotItemStepsPanel'

vi.mock('sonner', () => ({ toast: { error: vi.fn() } }))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: vi.fn(async () => ({ machineName: 'studio' }))
}))

const command =
  'orca worktree rm --worktree "id:abc::/Users/someone/orca/workspaces/proj/wt" --force'
function item(host: string): BotItem {
  const steps = botItemStepsFromEvents(
    { id: 1, data: { steps: [{ title: 'Remove it', command, host }] } },
    [],
    'e1'
  )!
  return { id: 'i1', steps } as unknown as BotItem
}
const otherBot = { id: 'bot-x', folderWorkspaceId: 'bot-x-ws' } as unknown as Bot

beforeEach(() => {
  useAppStore.setState({
    settings: { machineName: '' } as never,
    folderWorkspaces: [makeFolderWorkspace({ id: 'bot-x-ws', executionHostId: 'local' })]
  } as never)
})
afterEach(cleanup)

const run = (): HTMLButtonElement => screen.getByRole('button', { name: 'Run' })
const open = (): HTMLButtonElement => screen.getByRole('button', { name: 'Open in terminal' })

it('enables both buttons for this Mac by its own name, with quotes and :: in the command', async () => {
  render(<BotItemStepsPanel bot={otherBot} item={item('Studio')} />, { wrapper: TooltipProvider })
  await waitFor(() => expect(run().disabled).toBe(false))
  expect(open().disabled).toBe(false)
  expect(document.querySelector('[data-bot-item-step-why]')).toBeNull()
})

it('a computer Orca does not know leaves them off and says why under the step', async () => {
  render(<BotItemStepsPanel bot={otherBot} item={item('somewhere-else')} />, {
    wrapper: TooltipProvider
  })
  expect(run().disabled).toBe(true)
  expect(open().disabled).toBe(true)
  expect(screen.getByRole('note').textContent).toContain("doesn't know this computer")
})
