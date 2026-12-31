/** @vitest-environment happy-dom */
// BAD-2329 (FORK.md): both sidebars that list threads, over the real store and thread history, tell
// which automations keep running once a chat is marked as done. Only the runtime's answers are stood in.
import { act, createElement, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { toast } from 'sonner'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { ConfirmationDialogContext } from '@/lib/confirmation/confirmation-dialog-context'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import SidebarThreads from '@/components/sidebar/threads/SidebarThreads'
import UnifiedThreadsHost from '@/components/sidebar/threads/unified/UnifiedThreadsHost'
import { useUnifiedThreads } from '@/components/sidebar/threads/unified/unified-threads-store'
import { chatPaneKey } from '#shared/agent-session/view/structured-agent-session-projection'
import { STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY } from '#shared/agent-session/capabilities/agent-session-runtime-capabilities'
import { RUNTIME_PROTOCOL_VERSION } from '#shared/remote-runtime/protocol/protocol-version'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'

const CHAT = 'session-1'
const WORKSPACE = 'repo-1::/work/app'
const SERVER = 'server-1'
const TITLE = "This thread's automations keep running"

const AUTOMATIONS = [
  { id: 'a1', name: 'Nightly check', enabled: true, forkMaker: { kind: 'agent', session: CHAT } },
  { id: 'a2', name: 'Other chat', enabled: true, forkMaker: { kind: 'agent', session: 'other' } }
]

const initial = useAppStore.getState()
const asked: string[] = []
let root: Root | undefined

const STATUS = {
  runtimeId: 'runtime-1',
  runtimeProtocolVersion: RUNTIME_PROTOCOL_VERSION,
  capabilities: [STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY]
}

/** What the runtime says; closing the chat takes its tab away, as the runtime's next tab list does. */
function answer(host: string, method: string): unknown {
  if (method === 'automation.list') {
    asked.push(host)
  } else if (method === 'session.tabs.close') {
    useAppStore.setState({ unifiedTabsByWorktree: { [WORKSPACE]: [] } })
  }
  const results: Record<string, unknown> = {
    'automation.list': { automations: AUTOMATIONS },
    'session.tabs.close': { closed: true, retirementConfirmed: true },
    'session.tabs.listAll': { snapshots: [] },
    'bots.list': { bots: [] },
    'bots.groups.list': { groups: [] }
  }
  return { ok: true, result: results[method] ?? STATUS, _meta: { runtimeId: 'runtime-1' } }
}

function seed(host: ExecutionHostId, unified: boolean): void {
  const state = {
    settings: { ...initial.settings, experimentalUnifiedSidebar: unified },
    activeOrcaProfileId: 'profile-1',
    workspaceSessionReady: true,
    repos: [{ id: 'repo-1', path: '/work/app', displayName: 'app', executionHostId: host }],
    worktreesByRepo: {
      'repo-1': [
        { id: WORKSPACE, repoId: 'repo-1', path: '/work/app', displayName: 'app', hostId: host }
      ]
    },
    unifiedTabsByWorktree: {
      [WORKSPACE]: [
        {
          id: 'tab-1',
          contentType: 'agent-session',
          entityId: CHAT,
          agentSessionAgent: 'codex',
          worktreeId: WORKSPACE,
          groupId: 'group-1',
          createdAt: 1,
          executionHostId: host
        }
      ]
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the fields a thread row reads.
  useAppStore.setState(state as unknown as Partial<AppState>)
}

async function render(node: ReactElement): Promise<void> {
  const container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
  const confirmed = { value: async () => true }
  const app = createElement(ConfirmationDialogContext.Provider, confirmed, node)
  await act(async () => root?.render(createElement(TooltipProvider, null, app)))
}

const classic = () =>
  createElement(SidebarThreads, {
    onOpen: () => {},
    visible: true,
    standalone: true,
    projectsCollapsed: false,
    projectsFirst: false
  })

async function press(label: string): Promise<void> {
  const button = [...document.querySelectorAll('button')].find((each) =>
    (each.getAttribute('aria-label') ?? each.textContent).startsWith(label)
  )
  expect(button, `${label} in ${document.body.textContent}`).toBeDefined()
  await act(async () => button?.click())
}

const told = () =>
  toast
    .getHistory()
    .flatMap((shown) => ('title' in shown ? [[shown.title, shown.description]] : []))

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  asked.length = 0
  Object.assign(window, {
    api: {
      runtime: { call: async ({ method }: { method: string }) => answer('local', method) },
      runtimeEnvironments: {
        call: async ({ selector, method }: { selector: string; method: string }) =>
          answer(selector, method)
      }
    }
  })
})

afterEach(async () => {
  await act(async () => root?.unmount())
  root = undefined
  document.body.innerHTML = ''
  Reflect.deleteProperty(window, '__ORCA_WEB_CLIENT__')
  toast.dismiss()
  useAppStore.setState(initial, true)
})

describe('a chat marked as done tells which automations keep running', () => {
  it.each([
    ['the desktop window', false, 'local', 'local'],
    ["a server's web page", true, `runtime:${SERVER}`, SERVER]
  ] as const)('from the Threads section in %s', async (_name, web, host, asks) => {
    if (web) {
      Object.assign(window, { __ORCA_WEB_CLIENT__: true })
    }
    seed(host, false)
    await render(classic())
    const before = told().length
    await press('Move to Done')
    await vi.waitFor(() => expect(told().slice(before)).toEqual([[TITLE, '"Nightly check"']]))
    expect(asked).toEqual([asks])

    await press('Done')
    await press('Reopen thread')
    expect(asked).toEqual([asks])
  })

  it.each([
    ['the desktop window', false, 'local', 'local'],
    ["a server's web page", true, `runtime:${SERVER}`, SERVER]
  ] as const)('from the unified sidebar in %s', async (_name, web, host, asks) => {
    if (web) {
      Object.assign(window, { __ORCA_WEB_CLIENT__: true })
    }
    seed(host, true)
    await render(createElement(UnifiedThreadsHost))
    const before = told().length
    await act(async () => useUnifiedThreads.getState().actions?.archive(chatPaneKey(CHAT)))
    await vi.waitFor(() => expect(told().slice(before)).toContainEqual([TITLE, '"Nightly check"']))
    expect(asked).toEqual([asks])
    expect(useAppStore.getState().unifiedTabsByWorktree[WORKSPACE]).toEqual([])
  })
})
