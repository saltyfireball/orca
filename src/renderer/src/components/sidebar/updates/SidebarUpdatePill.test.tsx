// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import type { AgentCliUpdateHost } from '@/store/slices/runtime-host-updates/agent-cli-updates'
import type * as cliDef from '../../../../../shared/agent-launch/installation/agent-cli-update'
import type { UpdateStatus } from '../../../../../shared/updater/update-status-types'
import { SidebarUpdatePillGate } from './SidebarUpdatePillGate'
import * as model from './sidebar-update-pill-model'

const init = useAppStore.getState()
const prevApi = window.api
const u = (agent: cliDef.AgentCliUpdateAgent, runnable = true): cliDef.AgentCliUpdate => ({
  agent,
  installedVersion: '1',
  latestVersion: '2',
  command: `${agent} u`,
  runnable
})
const [C, X] = [u('claude'), u('codex')]
const IDLE: UpdateStatus = { state: 'idle' }
const AVAIL: UpdateStatus = { state: 'available', version: '1.5.0', changelog: null }
const READY: UpdateStatus = { state: 'downloaded', version: '1.5.0' }
const runX: AgentCliUpdateHost['runs'] = { codex: { phase: 'running' } }
const failC = (at: number): AgentCliUpdateHost['runs'] => ({
  claude: { phase: 'failed', output: 'e', finishedAt: at }
})
const H = (updates: cliDef.AgentCliUpdate[], runs: AgentCliUpdateHost['runs'] = {}) =>
  new Map<string, AgentCliUpdateHost>([['', { updates, runs }]])
const setSt = (p: Partial<typeof init>) => act(() => useAppStore.setState(p))
const err = (o: Partial<Extract<UpdateStatus, { state: 'error' }>>): UpdateStatus => ({
  state: 'error',
  message: 'e',
  ...o
})
const fBtn = (name: string) => screen.findByRole('button', { name })

function chk(
  exp: Record<string, unknown> | null,
  s: UpdateStatus = IDLE,
  o: { dis?: string; web?: boolean } = {}
) {
  const { dis = null, web = false } = o
  const st = {
    updateStatus: s,
    dismissedUpdateVersion: dis,
    updateUserInitiatedCycle: false,
    updateSettingsRun: null,
    updateCardCollapsed: true
  }
  expect(Boolean(model.classifyAppKind(st, web))).toBe(!!exp)
  expect(model.deriveSidebarUpdatePillView(st, { isWeb: web })).toEqual(
    exp ? expect.objectContaining(exp) : null
  )
}

describe('SidebarUpdatePill', () => {
  afterEach(() => {
    cleanup()
    window.localStorage.clear()
    useAppStore.setState(init, true)
    window.api = prevApi
    vi.restoreAllMocks()
  })

  it('derives app update labels, dismissal, edge cases, and paired web', () => {
    const dl = (percent: number, automaticDownload = false): UpdateStatus => ({
      state: 'downloading',
      version: '1.5.0',
      percent,
      automaticDownload
    })
    chk(null, IDLE)
    chk(null, READY)
    chk({ label: 'Downloading 43%' }, dl(42.6))
    chk({ label: 'Preparing…' }, { ...READY, installing: true })
    // Fork (BAD-1854): a failure names what failed, and its tooltip why.
    chk(
      { phase: 'failed', label: 'Update check failed', title: 'Update check failed: e' },
      err({ userInitiated: true })
    )
    chk(
      { phase: 'failed', label: 'Update failed', title: 'Update failed: e' },
      err({ userInitiated: true, version: '1.5.0' })
    )
    chk(
      {
        label: 'Update check failed',
        title: "Update check failed: Couldn't reach the update server. Try again in a few minutes."
      },
      err({ userInitiated: true, message: 'x', messageCode: 'updateServerUnreachable' })
    )
    // Upstream v1.4.329: the corner card shows these, so the sidebar does not.
    chk(null, AVAIL)
    chk(null, { ...AVAIL, externallyManaged: true })
    chk({ appKind: 'ready-man', action: null }, err({ version: '1.5.0', installOnQuit: true }))
    const block = { reason: 'running-instances' as const, instances: [] }
    chk({ appKind: 'wait', action: null }, err({ installBlock: block }))
    chk(null, err({ version: '1.5.0', installBlock: block }), { dis: '1.5.0' })
    chk(null, dl(33, true))
    chk(null, READY, { web: true })
  })

  it('leaves failures of Settings-started runs to Settings, and only those', () => {
    const fails = (...steps: (UpdateStatus | 'settings' | 'sidebar')[]) => {
      const st = useAppStore.getState()
      for (const step of steps) {
        if (typeof step === 'string') {
          st.setUpdateStartedInSettings(step === 'settings')
        } else {
          st.setUpdateStatus(step)
        }
      }
      // The card is minimized: open, it shows the failure and the sidebar does not.
      const state = { ...useAppStore.getState(), updateCardCollapsed: true }
      const view = model.deriveSidebarUpdatePillView(state, { isWeb: false })
      useAppStore.setState(init, true)
      return view?.appKind === 'fail'
    }
    const check: UpdateStatus = { state: 'checking', userInitiated: true }
    const autoCheck: UpdateStatus = { state: 'checking' }
    const dlErr = err({ version: '1.5.0', failurePhase: 'download' })
    const dl: UpdateStatus = { state: 'downloading', version: '1.5.0', percent: 0 }
    expect(fails(check, err({ userInitiated: true }))).toBe(true)
    expect(fails('settings', check, err({ userInitiated: true }))).toBe(false)
    expect(fails(AVAIL, 'settings', dl, dlErr)).toBe(false)
    expect(fails('settings', check, AVAIL, 'sidebar', dl, dlErr)).toBe(true)
    expect(fails('settings', check, AVAIL, 'settings', dl, dlErr, 'sidebar', dl, dlErr)).toBe(true)
    expect(fails('settings', check, AVAIL, dl, dlErr)).toBe(true)
    expect(
      fails('settings', check, err({ userInitiated: true }), autoCheck, AVAIL, dl, dlErr)
    ).toBe(true)
    expect(fails('settings', check, AVAIL, check, err({ userInitiated: true }))).toBe(true)
    // A failure of an update the team requires stays on the card, minimized or not.
    expect(fails('settings', check, err({ requiredByTeam: true }))).toBe(false)
  })

  it('never renders a sidebar banner for CLI updates or CLI failures', async () => {
    setSt({
      updateStatus: IDLE,
      agentCliUpdates: H([C, X], { ...failC(1000), codex: { phase: 'running' } })
    })
    const { container } = render(<SidebarUpdatePillGate />)
    await act(() => Promise.resolve())
    expect(container.querySelector('[data-sidebar-update-pill]')).toBeNull()
    expect(screen.queryByText(/failed/i)).toBeNull()
    expect(screen.queryByText(/CLI/i)).toBeNull()
  })

  it('handles app update actions and persistent dismiss', async () => {
    const noop = async () => {}
    const [download, quitAndInstall] = [vi.fn(noop), vi.fn(noop)]
    const updater = {
      ...window.api?.updater,
      download,
      quitAndInstall,
      dismissAvailableUpdate: noop,
      dismissNudge: noop
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests stub only updater/ui methods invoked here.
    window.api = {
      ...window.api,
      updater,
      ui: { ...window.api?.ui, set: noop, writeClipboardText: noop }
    } as unknown as typeof window.api

    const { unmount } = render(<SidebarUpdatePillGate />)
    expect(document.querySelector('[data-sidebar-update-pill]')).toBeNull()

    const required: UpdateStatus = { ...AVAIL, requiredByTeam: true }
    setSt({
      updateStatus: required,
      dismissedUpdateVersion: '1.5.0',
      agentCliUpdates: H([X], runX)
    })
    fireEvent.click(await fBtn('Update'))
    expect(download).toHaveBeenCalledTimes(1)
    expect(quitAndInstall).not.toHaveBeenCalled()

    setSt({
      updateStatus: err({
        version: '1.5.0',
        installBlock: { reason: 'running-instances', instances: [] }
      }),
      dismissedUpdateVersion: null,
      updateCardCollapsed: true,
      agentCliUpdates: new Map()
    })
    fireEvent.click(await fBtn('Update waiting'))
    fireEvent.click(await fBtn('Later'))
    expect(useAppStore.getState().dismissedUpdateVersion).toBe('1.5.0')
    unmount()
    render(<SidebarUpdatePillGate />)
    expect(document.querySelector('[data-sidebar-update-pill]')).toBeNull()
  })
})
