import { afterEach, describe, expect, it } from 'vitest'
import { setMainHttpClient } from '../../network/http-client'
import { postFeedback } from './feedback-request'

// The fork sends feedback to its own address (no FEEDBACK_API_URL); any URL shows the route.
const FEEDBACK_API_URL = 'https://feedback.example.test/v1/feedback'

describe('postFeedback', () => {
  afterEach(() => {
    setMainHttpClient(null)
  })

  it('sends the feedback POST through the main proxy-aware HTTP client', async () => {
    const calls: { url: string; init?: RequestInit }[] = []
    setMainHttpClient({
      proxySession: () => null,
      fetch: async (url, init) => {
        calls.push({ url, init })
        return new Response('{"ok":true}', { status: 200 })
      }
    })

    const response = await postFeedback(FEEDBACK_API_URL, {
      feedback: 'The diff card shows a stray line number.',
      submissionType: 'feedback',
      githubLogin: null,
      githubEmail: null,
      appVersion: '0.0.0-test',
      platform: 'darwin',
      osRelease: '23.0.0',
      arch: 'arm64'
    })

    expect(response.status).toBe(200)
    expect(calls).toHaveLength(1)
    expect(calls[0]?.url).toBe(FEEDBACK_API_URL)
    expect(calls[0]?.init?.method).toBe('POST')
  })
})
