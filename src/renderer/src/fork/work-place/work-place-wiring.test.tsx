// @vitest-environment happy-dom
// BAD-1471: where work happens, through the real chat markdown and Items row.
import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as OpenWorker from '@/lib/open-orchestration-worker'
import type * as OpenSender from '@/lib/agent-session/open/open-agent-message-sender'

const opened = vi.hoisted(() => ({
  workers: [] as { dispatchId: string; target: unknown }[],
  parties: [] as { address: string; target: unknown }[]
}))

vi.mock('@/lib/open-orchestration-worker', async (importOriginal) => ({
  ...(await importOriginal<typeof OpenWorker>()),
  openOrchestrationWorker: (worker: { dispatchId: string }, target: unknown) => {
    opened.workers.push({ dispatchId: worker.dispatchId, target })
  }
}))
vi.mock('@/lib/agent-session/open/open-agent-message-sender', async (importOriginal) => ({
  ...(await importOriginal<typeof OpenSender>()),
  openOrchestrationDispatch: async (address: string, _label: string, target: unknown) => {
    opened.parties.push({ address, target })
  }
}))

import { NativeChatMarkdown } from '@/components/native-chat/markdown/NativeChatMarkdown'
import { BotItemRow } from '@/components/bots/items/list/BotItemRow'
import { TooltipProvider } from '@/components/ui/tooltip'
import { makeTestBotItem } from '../../../../shared/bots/items/bot-item.test-fixture'
import { makeTestBot } from '../../../../shared/bots/core/bot.test-fixture'
import type { BotItem, BotItemWorkerState } from '../../../../shared/bots/items/bot-items'
import { AgentKanbanCard } from '@/components/dashboard/board/AgentKanbanCard'
import { useAppStore } from '@/store'
import { publishBots } from '@/lib/bot-catalog-snapshot'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import {
  folderWorkspaceKey,
  worktreeWorkspaceKey
} from '../../../../shared/workspace/identity/workspace-scope'

beforeEach(() => {
  opened.workers = []
  opened.parties = []
})
afterEach(cleanup)

it('opens the worker and the chat an agent names in its words, linked or bare', () => {
  const { container } = render(
    <NativeChatMarkdown
      variant="document"
      content={
        'The build runs in [the build worker](dispatch:ctx_0a1b2c3d). ' +
        'Its reviewer is ctx_9f8e7d6c, and the handoff went to `orca_session_id:chat-4242`. ' +
        'A plain [site](https://example.com) and `ctx_` text stay as they are.'
      }
    />
  )
  const links = [...container.querySelectorAll<HTMLElement>('[data-fork-work-link]')]
  expect(links.map((link) => [link.dataset.forkWorkLink, link.textContent])).toEqual([
    ['dispatch:ctx_0a1b2c3d', 'the build worker'],
    ['dispatch:ctx_9f8e7d6c', 'ctx_9f8e7d6c'],
    ['orca_session_id:chat-4242', 'orca_session_id:chat-4242']
  ])
  // The code span keeps its code look inside the link.
  expect(links[2]!.querySelector('code')).not.toBeNull()
  fireEvent.click(links[0]!)
  fireEvent.click(links[2]!)
  expect(opened.workers).toEqual([{ dispatchId: 'ctx_0a1b2c3d', target: { kind: 'local' } }])
  expect(opened.parties).toEqual([
    { address: 'orca_session_id:chat-4242', target: { kind: 'local' } }
  ])
})

function inProgress(state: BotItemWorkerState, version = 3): BotItem {
  return makeTestBotItem(12, {
    title: 'Publish from the report page',
    status: 'working',
    version,
    links: [
      {
        kind: 'dispatch',
        ref: 'ctx_00aa11bb',
        latest: null,
        title: 'Report page publish button',
        state,
        host: null,
        startedAt: 1_000,
        settledAt: state === 'working' ? null : 2_000,
        report: null,
        pr: null
      }
    ]
  })
}

const SNOOZING = { snooze: () => {}, pick: () => {}, dialog: null }
const NOOP = (): void => {}

// Props that stay the same object across renders, as the Items list passes them, so the row's memo
// decides alone whether it draws again.
function Row({ item }: { item: BotItem }): React.JSX.Element {
  return (
    <TooltipProvider>
      <BotItemRow
        bot={BOT}
        item={item}
        stale={false}
        snoozing={SNOOZING}
        unseen={false}
        selected={false}
        selecting={false}
        now={10_000}
        onSelect={NOOP}
        onAction={NOOP}
        workBot={BOT}
      />
    </TooltipProvider>
  )
}

const BOT = makeTestBot({ id: 'bot-a', name: 'Atlas' })

it("names an In progress item's worker with its computer and state, and opens it on a click", () => {
  const { container, rerender } = render(<Row item={inProgress('working')} />)
  const place = container.querySelector<HTMLElement>('[data-fork-work-place]')
  expect(place?.getAttribute('title')).toBe('Report page publish button on this computer, working')
  fireEvent.click(place!)
  expect(opened.workers).toEqual([{ dispatchId: 'ctx_00aa11bb', target: { kind: 'local' } }])
  // The worker finishing changes no item version; the row still says so.
  rerender(<Row item={inProgress('completed')} />)
  expect(container.querySelector('[data-fork-work-place]')?.getAttribute('title')).toBe(
    'Report page publish button on this computer, finished'
  )
})

it("names a dashboard card's bot, card key and computer for a workspace under the bot's home", () => {
  const bot = makeTestBot({ id: 'bot-b', name: 'Beacon', folderWorkspaceId: 'fw-beacon' })
  const worktree = makeWorktree({
    id: 'repo-1::/abc-12-publish',
    repoId: 'repo-1',
    path: '/abc-12-publish',
    branch: 'someone/abc-12-publish-button'
  })
  const before = useAppStore.getState()
  useAppStore.setState({
    folderWorkspaces: [makeFolderWorkspace({ id: 'fw-beacon', name: 'Beacon' })],
    worktreesByRepo: { 'repo-1': [worktree] },
    workspaceLineageByChildKey: {
      [worktreeWorkspaceKey(worktree.id)]: {
        childWorkspaceKey: worktreeWorkspaceKey(worktree.id),
        parentWorkspaceKey: folderWorkspaceKey('fw-beacon'),
        origin: 'orchestration' as const,
        capture: { source: 'orchestration-context' as const, confidence: 'explicit' as const },
        createdAt: 1
      }
    }
  })
  publishBots([bot])
  try {
    const { container } = render(
      <TooltipProvider>
        <AgentKanbanCard
          card={{
            paneKey: 'tab-1:leaf-1',
            ptyId: null,
            agentType: 'claude',
            bucket: 'working',
            dotState: 'working',
            task: 'Add the publish button',
            repoId: 'repo-1',
            worktreeId: worktree.id,
            tabId: 'tab-1',
            leafId: 'leaf-1',
            repoName: 'reports',
            worktreeName: 'publish',
            hostKind: 'local',
            startedAt: 1,
            finishedAt: null,
            stateChangedAt: 1,
            unseen: false
          }}
          now={10_000}
          subagentsOpen={false}
          onToggleSubagents={NOOP}
          onOpenTerminal={NOOP}
        />
      </TooltipProvider>
    )
    const line = container.querySelector('[data-fork-dashboard-work]')
    expect(line?.querySelector('[title="Beacon"]')?.textContent).toContain('Beacon')
    expect(line?.textContent).toContain('ABC-12')
    expect(line?.textContent).toContain('on this computer')
  } finally {
    publishBots([])
    useAppStore.setState(before, true)
  }
})
