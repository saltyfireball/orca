// BAD-1918: the Worker's body reader and ingress's signature checks, on the real functions in node
// (wrangler's local proxy takes a whole upload whatever the Worker reads, so workerd cannot show it).
// A body that counts its chunks shows what was read: a missing signature reads none, and a body with
// no length is read only up to the cap. Made-up secrets only.
import { describe, expect, it, vi } from 'vitest'

vi.mock('cloudflare:workers', () => ({ DurableObject: class {} }))

const { readText } = await import('../src/http')
const { githubWebhook, linearWebhook, slackInteraction, slackWebhook } = await import('../src/ingress')

const CHUNK = 64 * 1024

/** A body of `chunks` chunks (64 MB unless told) and how many were read from it; none is pulled ahead. */
function counted(chunks = 1024) {
  const seen = { pulled: 0 }
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (seen.pulled >= chunks) {
        controller.close()
        return
      }
      seen.pulled++
      controller.enqueue(new Uint8Array(CHUNK).fill(97))
    }
  }, { highWaterMark: 0 })
  return { body, seen }
}

const post = (body: ReadableStream<Uint8Array>, headers: Record<string, string>) =>
  new Request('https://connector.example.test/webhooks/x', { method: 'POST', body, headers, duplex: 'half' } as RequestInit)

// No source call happens before the checks under test, so the database is never reached.
const env = { GITHUB_WEBHOOK_SECRET: 'github-secret-for-tests', SLACK_SIGNING_SECRET: 'slack-secret-for-tests' } as never

describe('readText', () => {
  it('stops reading a body with no length at the cap, and reads a small one whole', async () => {
    const endless = counted()
    expect(await readText(post(endless.body, {}), 1024 * 1024)).toBeNull()
    // The cap and the chunk in flight past it, never the rest.
    expect(endless.seen.pulled).toBeLessThanOrEqual(1024 * 1024 / CHUNK + 2)
    const small = counted(3)
    expect((await readText(post(small.body, {}), 1024 * 1024))?.length).toBe(3 * CHUNK)
  })

  it('refuses a declared length past the cap without reading', async () => {
    const big = counted()
    expect(await readText(post(big.body, { 'content-length': String(2 * 1024 * 1024) }), 1024 * 1024)).toBeNull()
    expect(big.seen.pulled).toBe(0)
  })
})

describe('ingress', () => {
  it('refuses a missing or malformed signature before reading any of the body', async () => {
    const now = String(Math.floor(Date.now() / 1000))
    const cases: [(env: never, request: Request) => Promise<Response>, Record<string, string>][] = [
      [githubWebhook, { 'x-github-event': 'issue_comment', 'x-github-delivery': 'd-1' }],
      [githubWebhook, { 'x-hub-signature-256': 'sha1=abc' }],
      [linearWebhook, {}],
      [slackWebhook, { 'x-slack-request-timestamp': now }],
      [slackWebhook, { 'x-slack-request-timestamp': String(Number(now) - 3600), 'x-slack-signature': `v0=${'a'.repeat(64)}` }],
      [slackInteraction, { 'x-slack-request-timestamp': now, 'x-slack-signature': 'v1=x' }]
    ]
    for (const [handler, headers] of cases) {
      const endless = counted()
      const answer = await handler(env, post(endless.body, headers))
      expect(answer.status).toBe(401)
      expect(endless.seen.pulled).toBe(0)
    }
  })

  it('reads a Slack or Linear body with a well-formed signature only up to 1 MB', async () => {
    const now = String(Math.floor(Date.now() / 1000))
    for (const [handler, headers] of [
      [slackWebhook, { 'x-slack-request-timestamp': now, 'x-slack-signature': `v0=${'a'.repeat(64)}` }],
      [linearWebhook, { 'linear-signature': 'a'.repeat(64) }]
    ] as const) {
      const endless = counted()
      const answer = await handler(env, post(endless.body, headers))
      expect(answer.status).toBe(413)
      expect(endless.seen.pulled).toBeLessThanOrEqual(1024 * 1024 / CHUNK + 2)
    }
  })
})
