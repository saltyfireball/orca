import type { Session } from 'electron'
import { fetchWithElectronClientRequest } from '../../host/electron-client-request-fetch'
import {
  advanceRedirect,
  MAX_REDIRECTS,
  readRequestBody,
  stampResponseMeta
} from '../../network/node-env-proxy-fetch'
import { REDIRECT_STATUSES } from '../../network/node-env-proxy-request'

/** Chromium resends every header to a redirect's server, so a request with a secret takes each hop here. */
export async function fetchKeepingSecretsHome(
  url: string,
  init: RequestInit,
  targetSession: Session
): Promise<Response> {
  const signal = init.signal ?? undefined
  const first = new Request(url, { ...init, redirect: 'manual' })
  const streams = init.body instanceof ReadableStream
  const headers = new Headers(first.headers)
  let body = first.body && !streams ? await readRequestBody(first, signal) : undefined
  let currentUrl = new URL(url)
  let method = first.method
  for (let redirects = 0; ; redirects += 1) {
    const request =
      redirects === 0 && streams
        ? first
        : new Request(currentUrl, { ...init, method, headers, body, redirect: 'manual' })
    const response = await fetchWithElectronClientRequest(request, targetSession, init.credentials)
    const location = response.headers.get('location')
    if (!REDIRECT_STATUSES.has(response.status) || !location) {
      return stampResponseMeta(response, currentUrl, redirects > 0)
    }
    await response.body?.cancel().catch(() => undefined)
    if (redirects >= MAX_REDIRECTS) {
      throw new TypeError(`Too many redirects (>${MAX_REDIRECTS})`)
    }
    ;({
      url: currentUrl,
      method,
      body
    } = advanceRedirect(
      currentUrl,
      method,
      headers,
      body,
      response.status,
      location,
      streams && redirects === 0
    ))
  }
}
