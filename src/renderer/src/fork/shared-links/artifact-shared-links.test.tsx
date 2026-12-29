// @vitest-environment happy-dom
// BAD-2164: Settings > Shared links lists the published artifacts and stops one, through the real
// pane, list and delete; only the computer's answers are made up.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { SharedLinksSettingsPane } from '../../components/settings/bots/SharedLinksSettingsPane'
import { TooltipProvider } from '../../components/ui/tooltip'
import { ConfirmationDialogContext } from '../../lib/confirmation/confirmation-dialog-context'
import { useAppStore } from '../../store'
import type { OrcaProfileAuthStatus } from '#shared/orca-profiles/orca-profiles'

type Page = { artifacts: unknown[]; nextCursor?: string }
const cloud = vi.hoisted((): { pages: Record<string, Page>; down: boolean; deleted: string[] } => ({
  pages: {},
  down: false,
  deleted: []
}))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: async (
    _target: unknown,
    method: string,
    params: { cursor?: string; id?: string }
  ) => {
    if (cloud.down) {
      throw new Error('unreachable')
    }
    if (method === 'artifacts.list') {
      return { status: 'ok', value: cloud.pages[params.cursor ?? ''] }
    }
    if (method === 'artifacts.delete') {
      cloud.deleted.push(params.id!)
      return { status: 'ok', value: undefined }
    }
    throw new Error(`unexpected ${method}`)
  }
}))
vi.mock('../../components/bots/sharing/BotSharedLinksList', () => ({
  BotSharedLinksList: () => null
}))

const SIGNED_IN: OrcaProfileAuthStatus = {
  activeProfileId: 'profile',
  configured: true,
  state: 'connected',
  persistence: 'encrypted'
}

const item = (slug: string, title: string) => ({
  shareUrl: `https://share.example.test/a/${slug}`,
  artifact: {
    slug,
    title,
    sourceContentType: 'text/markdown',
    createdAt: '2026-03-01T10:00:00.000Z',
    updatedAt: '2026-03-01T10:00:00.000Z',
    expiresAt: '2099-03-01T10:00:00.000Z'
  }
})

beforeEach(() => {
  cloud.pages = { '': { artifacts: [item('plan', 'Garden plan'), item('list', 'Seed list')] } }
  cloud.down = false
  cloud.deleted = []
  vi.spyOn(console, 'error').mockImplementation(() => {})
  useAppStore.setState({ orcaProfileAuthStatus: SIGNED_IN })
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const yes = async (): Promise<boolean> => true
const show = async () => {
  await act(async () => {
    render(
      <ConfirmationDialogContext.Provider value={yes}>
        <TooltipProvider>
          <SharedLinksSettingsPane />
        </TooltipProvider>
      </ConfirmationDialogContext.Provider>
    )
  })
}
const press = (name: string) =>
  act(async () => void fireEvent.click(screen.getByRole('button', { name })))

it('lists each published artifact and stops the one asked', async () => {
  await show()
  expect(screen.getByText('https://share.example.test/a/plan')).toBeTruthy()
  await press('Stop sharing Garden plan')
  await waitFor(() => expect(screen.queryByText('Garden plan')).toBeNull())
  expect(cloud.deleted).toEqual(['plan'])
  expect(screen.getByText('Seed list')).toBeTruthy()
})

it('says a list that did not load, never that it is empty, and loads it on Retry', async () => {
  cloud.down = true
  await show()
  expect(screen.getByRole('alert').textContent).toBe('Could not load artifacts.')
  expect(screen.queryByText('No published artifacts.')).toBeNull()
  cloud.down = false
  await press('Retry')
  expect(screen.getByText('Garden plan')).toBeTruthy()
})

it('offers the next page instead of calling the list empty', async () => {
  cloud.pages = {
    '': { artifacts: [], nextCursor: 'two' },
    two: { artifacts: [item('later', 'Later page')] }
  }
  await show()
  expect(screen.queryByText('No published artifacts.')).toBeNull()
  await press('Load more')
  expect(screen.getByText('Later page')).toBeTruthy()
})

it('says to sign in when the account is signed out', async () => {
  useAppStore.setState({ orcaProfileAuthStatus: { ...SIGNED_IN, state: 'local' } })
  await show()
  expect(screen.getByText(/^Sign in to your account/)).toBeTruthy()
  expect(screen.queryByText('No published artifacts.')).toBeNull()
})
