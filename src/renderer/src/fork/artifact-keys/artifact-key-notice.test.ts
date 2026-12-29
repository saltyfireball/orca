// @vitest-environment happy-dom
// BAD-2194: the Publish button's flow holds a page with a key for the person, who may go on.
import { beforeEach, expect, it, vi } from 'vitest'
import {
  publishArtifactFromSurface,
  type PreparedArtifactRequest
} from '../../components/artifacts/artifact-publish-flow'
import { useAppStore } from '../../store'
import type { ArtifactWriteRequest } from '#shared/artifacts/artifacts'

const uploads = vi.hoisted((): unknown[] => [])
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: async (_target: unknown, _method: string, params: unknown) => {
    uploads.push(params)
    return { status: 'ok', value: { change: 'created', item: {} } }
  }
}))

const TOKEN = 'q8Zr71mWc04Tq8Zr71mW'
const page = (content: string): ArtifactWriteRequest => ({
  sourceKey: '/notes/report.md',
  content,
  contentType: 'text/markdown',
  fileName: 'report.md'
})

beforeEach(() => {
  uploads.length = 0
  useAppStore.setState({
    orcaProfileAuthStatus: {
      activeProfileId: 'profile',
      configured: true,
      state: 'connected',
      persistence: 'encrypted'
    }
  })
})

it('names the line, not the value, beside any other notice, then shares on a yes', async () => {
  const held: PreparedArtifactRequest[] = []
  const request = page(`# Report\n\nAPI_TOKEN=${TOKEN}`)
  await publishArtifactFromSurface(
    async () => ({ request, notice: 'An image is left out.' }),
    (prepared) => held.push(prepared)
  )
  expect(uploads).toEqual([])
  expect(held[0]?.notice).toMatch(/^An image is left out\. .*line 3 \(password or token\)/)
  expect(held[0]?.notice).not.toContain(TOKEN)

  // Share anyway publishes the held page with no further question.
  await publishArtifactFromSurface(async () => held[0]!.request)
  expect(uploads).toEqual([request])
})

it('shares a page without a key at once', async () => {
  const hold = vi.fn()
  await publishArtifactFromSurface(async () => page('# Report'), hold)
  expect(hold).not.toHaveBeenCalled()
  expect(uploads).toHaveLength(1)
})
