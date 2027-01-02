// @vitest-environment happy-dom
// BAD-2369: the sidebar's Remove Project, with the real modal host, dialog and store removal. Only
// the calls that leave the window are stand-ins.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { SidebarModalHost } from '@/components/sidebar/SidebarModalHost'
import { useAppStore } from '@/store'
import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'
import type { ProjectGroup } from '#shared/project/groups/project-group-types'
import type { Repo } from '#shared/repository/repo-types'
import type { ForkProjectWorkerLeft } from '#shared/fork/project-workers-left'

vi.mock('sonner', () => ({ toast: { error: vi.fn() } }))

const initial = useAppStore.getInitialState()
const lab: Repo = { id: 'lab', path: '/srv/lab', displayName: 'lab', badgeColor: '', addedAt: 1 }
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fields the delete reads.
const notes = {
  id: 'notes',
  name: 'notes',
  folderPath: '/srv/notes',
  projectGroupId: 'g1'
} as FolderWorkspace
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fields that say who owns the folder.
const group = { id: 'g1', name: 'g1', createdFrom: 'manual' } as ProjectGroup
const worker: ForkProjectWorkerLeft = { dispatchId: 'd1', name: 'Price check', project: 'shop' }

let workers: ForkProjectWorkerLeft[]
let calls: string[]
const removeForHost = vi.fn<() => Promise<void>>()
const deleteFolder = vi.fn<() => Promise<boolean>>()

beforeEach(() => {
  workers = [worker]
  calls = []
  removeForHost.mockImplementation(async () => void calls.push('removed'))
  deleteFolder.mockImplementation(async () => {
    calls.push('folder deleted')
    return true
  })
  const call = async ({ method, params }: { method: string; params: unknown }) => {
    if (method.startsWith('fork.projectWorkersLeft.')) {
      calls.push(`${method} ${JSON.stringify(params)}`)
    }
    const result = method === 'fork.projectWorkersLeft.read' ? { workers } : { notStopped: [] }
    return { id: 'test', ok: true, result, _meta: { runtimeId: 'test' } }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the calls these removals make.
  window.api = {
    runtime: { call },
    repos: { removeForHost },
    folderWorkspaces: { delete: deleteFolder }
  } as unknown as typeof window.api
  useAppStore.setState({ repos: [lab], folderWorkspaces: [notes], projectGroups: [group] })
})
afterEach(() => {
  cleanup()
  vi.resetAllMocks()
  useAppStore.setState(initial, true)
})

const READ = 'fork.projectWorkersLeft.read {"projects":[{"repoId":"lab","hostId":"local"}]}'
const STOP = 'fork.projectWorkersLeft.stop {"dispatchIds":["d1"]}'

async function open(modalData: Record<string, string> = {}): Promise<void> {
  render(<SidebarModalHost />)
  act(() =>
    useAppStore.getState().openModal('confirm-remove-folder', {
      repoId: 'lab',
      displayName: 'lab',
      hostId: 'local',
      ...modalData
    })
  )
  await screen.findByRole('dialog', {}, { timeout: 10_000 })
}
const press = (name: string): void => {
  fireEvent.click(screen.getByRole('button', { name }))
  // The modal host has already unmounted the dialog, before the removal or the stop is done.
  expect(screen.queryByRole('dialog')).toBeNull()
}
/** Lets a stop that should not come show itself: every stand-in answers without a timer. */
const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)))
const projectGone = () =>
  waitFor(() => expect(useAppStore.getState().repos).toEqual([]), { timeout: 10_000 })

it('names the worker and leaves it running when the box is not ticked', async () => {
  await open()
  expect((await screen.findByText(/"Price check" in shop/)).textContent).toContain('keep running')
  expect(screen.getByRole('checkbox').getAttribute('aria-checked')).toBe('false')
  press('Remove')
  await projectGone()
  await settle()
  expect(calls).toEqual([READ, 'removed'])
})

it('stops the ticked worker only once the project is gone, after the dialog has closed', async () => {
  let finishRemoval = (): void => {}
  removeForHost.mockImplementation(
    () =>
      new Promise((resolve) => {
        finishRemoval = () => {
          calls.push('removed')
          resolve()
        }
      })
  )
  await open()
  fireEvent.click(await screen.findByRole('checkbox'))
  press('Remove')
  await waitFor(() => expect(removeForHost).toHaveBeenCalledOnce(), { timeout: 10_000 })
  await settle()
  expect(calls).toEqual([READ])
  finishRemoval()
  await projectGone()
  await waitFor(() => expect(calls).toEqual([READ, 'removed', STOP]))
})

it('stops no ticked worker when the removal fails or is cancelled', async () => {
  removeForHost.mockRejectedValue(new Error('disk is read-only'))
  vi.spyOn(console, 'error').mockImplementation(() => {})
  await open()
  fireEvent.click(await screen.findByRole('checkbox'))
  press('Cancel')
  await settle()
  expect(removeForHost).not.toHaveBeenCalled()

  cleanup()
  await open()
  const box = await screen.findByRole('checkbox')
  expect(box.getAttribute('aria-checked')).toBe('false')
  fireEvent.click(box)
  press('Remove')
  await waitFor(() => expect(removeForHost).toHaveBeenCalledOnce(), { timeout: 10_000 })
  await settle()
  expect(useAppStore.getState().repos).toEqual([lab])
  expect(calls).toEqual([READ, READ])
})

it('shows no notice when the project has no such worker', async () => {
  workers = []
  await open()
  await settle()
  expect(screen.queryByRole('checkbox')).toBeNull()
  expect(screen.queryByText(/keep running/)).toBeNull()
  press('Remove')
  await projectGone()
  expect(calls).toEqual([READ, 'removed'])
})

it('asks about no workers when it removes a folder workspace', async () => {
  await open({ repoId: '', folderWorkspaceId: 'notes', displayName: 'notes' })
  await settle()
  expect(screen.queryByRole('checkbox')).toBeNull()
  press('Remove')
  await waitFor(() => expect(deleteFolder).toHaveBeenCalledOnce(), { timeout: 10_000 })
  await settle()
  expect(calls).toEqual(['folder deleted'])
})
