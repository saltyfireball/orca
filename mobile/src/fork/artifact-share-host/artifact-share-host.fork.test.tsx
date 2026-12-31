// BAD-2229: the phone's Artifacts library reads pages on the share host the computer names. Through
// the real library hook and reader; only the computers' answers are made up.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const answers = vi.hoisted((): Record<string, unknown> => ({}))
vi.mock('../../transport/connection/host-client-hooks', () => {
  const clients = new Map<string, unknown>()
  return {
    useHostClient: (hostId: string) => {
      if (!clients.has(hostId)) {
        clients.set(hostId, {
          sendRequest: async () => ({ id: '1', ok: true, result: answers[hostId] })
        })
      }
      return { client: clients.get(hostId), clientId: hostId, state: 'connected' }
    }
  }
})

// The library's module also holds the computer picker, which this test does not draw.
vi.mock('../../transport/connection/client-context', () => ({ useRpcClientContext: () => null }))

import { useArtifactLibrary } from '../../artifacts/use-artifact-library'

const UPSTREAM = 'https://share.onorca.dev'
const NAMED = 'https://share.example.test'
const list = (origins: string[], shareOrigin?: unknown) => ({
  status: 'ok',
  value: {
    artifacts: origins.map((origin, index) => ({
      shareUrl: `${origin}/a/page-${index}`,
      artifact: {
        slug: `page-${index}`,
        title: 'Garden plan',
        sourceContentType: 'text/markdown',
        updatedAt: '2026-03-01T10:00:00.000Z',
        expiresAt: '2026-04-01T10:00:00.000Z'
      }
    })),
    ...(shareOrigin === undefined ? {} : { shareOrigin })
  }
})

let renderer: ReactTestRenderer | null = null
let shown: Record<string, string[] | 'refused' | undefined> = {}

beforeEach(() => {
  shown = {}
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true)
})
afterEach(() => {
  act(() => renderer?.unmount())
  renderer = null
})

function Library({ host }: { host: string }) {
  const { query, pages } = useArtifactLibrary(host)
  shown[host] = query.isError
    ? 'refused'
    : pages?.flatMap((page) =>
        page.status === 'ok' ? page.value.artifacts.map((item) => item.shareUrl) : []
      )
  return null
}

async function open(computers: Record<string, unknown>): Promise<typeof shown> {
  Object.assign(answers, computers)
  await act(async () => {
    renderer = create(
      <QueryClientProvider client={new QueryClient()}>
        {Object.keys(computers).map((host) => (
          <Library key={host} host={host} />
        ))}
      </QueryClientProvider>
    )
  })
  await vi.waitFor(() =>
    act(async () => {
      expect(Object.values(shown).every((state) => state !== undefined)).toBe(true)
    })
  )
  return shown
}

it.each([
  {
    from: 'a computer on its own share host',
    answer: list([NAMED], NAMED),
    reads: [`${NAMED}/a/page-0`]
  },
  {
    from: "an older computer on upstream's host",
    answer: list([UPSTREAM]),
    reads: [`${UPSTREAM}/a/page-0`]
  },
  { from: 'an older computer that names no host', answer: list([NAMED]), reads: 'refused' },
  {
    from: 'a page on neither host',
    answer: list([NAMED, 'https://elsewhere.test'], NAMED),
    reads: 'refused'
  },
  {
    from: 'a host that only starts like it',
    answer: list([`${NAMED}.elsewhere.test`], NAMED),
    reads: 'refused'
  },
  {
    from: 'a host named without https',
    answer: list(['http://share.example.test'], 'http://share.example.test'),
    reads: 'refused'
  },
  {
    from: 'a host named with a path',
    answer: list([`${NAMED}/x`], `${NAMED}/x`),
    reads: 'refused'
  },
  {
    from: "a bad host name beside upstream's pages",
    answer: list([UPSTREAM], { no: 1 }),
    reads: [`${UPSTREAM}/a/page-0`]
  }
])('reads $from: $reads', async ({ answer, reads }) => {
  expect((await open({ desk: answer })).desk).toEqual(reads)
})

it("keeps one computer's host and bad answer to itself", async () => {
  expect(
    await open({
      own: list([NAMED], NAMED),
      other: list([NAMED], 'https://pages.example.test'),
      broken: 7,
      upstream: list([UPSTREAM])
    })
  ).toEqual({
    own: [`${NAMED}/a/page-0`],
    other: 'refused',
    broken: 'refused',
    upstream: [`${UPSTREAM}/a/page-0`]
  })
})
