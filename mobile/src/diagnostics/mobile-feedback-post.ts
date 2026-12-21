import { FORK_FEEDBACK_OFF_ERROR } from '../../../src/shared/fork/feedback-endpoint'
import { MOBILE_FEEDBACK_ENDPOINT } from './feedback-endpoint-config'

// Fork (BAD-895): reports go only to the build's own feedback address; unset posts nothing.
const OFF: MobileFeedbackPostResult = { ok: false, error: FORK_FEEDBACK_OFF_ERROR }
const SUBMISSION_TIMEOUT_MS = 10_000

export type MobileFeedbackPost = {
  feedback: string
  submissionType: 'connection_diagnostics' | 'crash'
  appVersion: string
  /** `android` or `ios`; sent as `mobile-<platform>` so the desktop's reports stay apart. */
  platform: string
  osRelease?: string
  arch?: string
}

export type MobileFeedbackPostResult = { ok: true } | { ok: false; error: string }

/** Posts text the caller already redacted and bounded, after an explicit user tap. */
export async function postMobileFeedback(
  post: MobileFeedbackPost,
  fetchImpl: (url: string, init: RequestInit) => Promise<Response> = fetch,
  endpoint: string | null = MOBILE_FEEDBACK_ENDPOINT
): Promise<MobileFeedbackPostResult> {
  if (!endpoint) {
    return OFF
  }
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), SUBMISSION_TIMEOUT_MS)
  try {
    const response = await fetchImpl(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        feedback: post.feedback,
        submissionType: post.submissionType,
        githubLogin: null,
        githubEmail: null,
        appVersion: post.appVersion,
        platform: `mobile-${post.platform}`,
        osRelease: post.osRelease ?? 'unknown',
        arch: post.arch ?? 'unknown'
      }),
      signal: controller.signal
    })
    return response.ok ? { ok: true } : { ok: false, error: `status ${response.status}` }
  } catch (error) {
    return {
      ok: false,
      error: controller.signal.aborted
        ? 'request timed out'
        : error instanceof Error
          ? error.message
          : 'request failed'
    }
  } finally {
    clearTimeout(timeout)
  }
}
