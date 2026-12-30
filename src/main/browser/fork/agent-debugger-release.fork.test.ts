// Fork test (BAD-2240): the debugger an agent's command attached to a page is let go. The real
// sessions, page queues, CDP proxy and page control; the page and the helper program are stubs.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  BrowserWindow: { fromWebContents: () => null },
  webContents: { fromId: () => null }
}))

import { AgentPageQueues } from '../agent-browser/command-queue/agent-page-queues'
import { AgentBrowserSessions } from '../agent-browser/session-lifecycle/agent-browser-sessions'
import {
  createMockWebContents,
  mockAsWebContents,
  type MockWebContents
} from '../cdp/transport/cdp-ws-proxy-test-harness'
import { runWithActiveRpcCaller } from '../../runtime/rpc/callers/active-call'
import { BrowserPageControl } from '../guest-lifecycle/manager/control/browser-page-control'

const PAGE = 'page-1'
const GUEST = 100
const MINUTE = 60_000

/** A part with only the members these paths call. */
function part<T>(members: object): T {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: leading and releasing a page read only the members given.
  return members as T
}

let page: MockWebContents
let queues: AgentPageQueues
let sessions: AgentBrowserSessions
let control: BrowserPageControl
let closed: number

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  page = createMockWebContents()
  closed = 0
  queues = new AgentPageQueues()
  control = new BrowserPageControl(
    part({
      guestIdByPageId: new Map([[PAGE, GUEST]]),
      worktreeIdByPageId: new Map(),
      policyAttachedGuestIds: new Set([GUEST]),
      popupOwnerByGuestId: new Map(),
      owningPageId: () => PAGE,
      guestIdsInTab: () => [GUEST],
      rendererForPage: () => null,
      isListedAsServerPage: () => false
    }),
    part({ listedPageId: () => PAGE, getOwningTabIdForPage: () => PAGE }),
    part({ idle: true, withdraw: () => {} }),
    part({}),
    part({ guestChanged: () => {} })
  )
  sessions = new AgentBrowserSessions(
    part({
      browserManager: { control, paintHolds: {} },
      pages: { getWebContents: () => mockAsWebContents(page, GUEST) },
      helperProcess: {
        closeStaleSession: async () => {},
        waitForSessionExit: async () => {},
        run: async () => {
          closed += 1
          return ''
        }
      },
      queues,
      watchPopupClose: () => {},
      forgetAllInterceptRoutes: () => {}
    })
  )
})
afterEach(async () => {
  await sessions.destroyAll()
  vi.useRealTimers()
})

/** One command of an agent, in the page's turn as the bridge runs it. */
function command(work: () => Promise<void> = async () => {}): Promise<unknown> {
  runWithActiveRpcCaller({ kind: 'local-cli' }, () => control.beginAgentCommand(PAGE).end())
  expect(control.isAgentLedGuest(GUEST)).toBe(true)
  return new Promise((resolve, reject) => {
    const execute = async (): Promise<void> => {
      await sessions.ensure(PAGE, PAGE, GUEST)
      await work()
    }
    queues.add(PAGE, { execute, resolve, reject })
    void queues.process(PAGE)
  })
}

const attached = () => page.webContents.debugger.isAttached()
const released = () => vi.waitFor(() => expect(attached()).toBe(false))

describe("letting go of a page's debugger (BAD-2240)", () => {
  it('lets go ten minutes after the last command, and attaches again for the next', async () => {
    await command()
    expect(attached()).toBe(true)
    await vi.advanceTimersByTimeAsync(9 * MINUTE)
    await command()
    await vi.advanceTimersByTimeAsync(9 * MINUTE)
    expect(attached()).toBe(true)
    await vi.advanceTimersByTimeAsync(MINUTE)
    await released()
    expect(closed).toBe(1)
    await command()
    expect(attached()).toBe(true)
  })

  it("lets go when a person's own input takes the page, after the commands that wait", async () => {
    let finish = (): void => {}
    const running = command(() => new Promise((resolve) => (finish = resolve)))
    await vi.waitFor(() => expect(attached()).toBe(true))
    const states: boolean[] = []
    const waiting = command(async () => void states.push(attached()))
    control.releaseAgentLead(GUEST)
    finish()
    await Promise.all([running, waiting])
    expect(states).toEqual([true])
    await released()
  })

  it('keeps what an agent set on the page through a click, until the ten minutes are over', async () => {
    await command(async () => sessions.get(PAGE)?.notePageSetting(['set', 'headers', '{}']))
    control.releaseAgentLead(GUEST)
    await command()
    expect(closed).toBe(0)
    await vi.advanceTimersByTimeAsync(10 * MINUTE)
    await released()
  })
})
