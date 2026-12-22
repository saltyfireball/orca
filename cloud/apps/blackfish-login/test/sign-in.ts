// One desktop sign-in against a running login Worker, as the desktop does it.
import { follow, pkce } from './browser'
import type { FakeGitHubUser, LoginWorker } from './harness'

export type SessionAnswer = {
  accessToken: string
  refreshToken: string
  expiresAt: number
  cloud: { userId: string; cloudProfileId: string; email: string }
}

export function postJson(worker: LoginWorker, path: string, body: unknown, accessToken?: string): Promise<Response> {
  return fetch(`${worker.url}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}) },
    body: JSON.stringify(body)
  })
}

/** `machineId`: the install the desktop names at sign-in, as profile-cloud-code-sign-in.ts sends it. */
export async function signInAs(worker: LoginWorker, user: FakeGitHubUser, machineId?: string): Promise<SessionAnswer> {
  worker.github.user = user
  const { verifier, challenge } = pkce()
  const redirectUri = 'http://127.0.0.1:53112/auth/callback'
  const url = new URL(`${worker.url}/v1/desktop/auth/authorize`)
  url.search = new URLSearchParams({
    client_id: 'orca-desktop',
    response_type: 'code',
    redirect_uri: redirectUri,
    nonce: 'n',
    state: 's',
    code_challenge: challenge,
    code_challenge_method: 'S256'
  }).toString()
  const landing = await follow(url.toString(), (target) => target.port === '53112')
  const code = new URL(landing.url).searchParams.get('code')
  const response = await postJson(worker, '/v1/desktop/auth/session', {
    code,
    codeVerifier: verifier,
    nonce: 'n',
    redirectUri,
    state: 's',
    ...(machineId ? { machineId } : {})
  })
  if (response.status !== 200) {
    throw new Error(`sign-in failed: ${response.status}`)
  }
  return (await response.json()) as SessionAnswer
}
