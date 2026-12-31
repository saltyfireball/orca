// Fork (BAD-2325): a direct sign-in request over Node's own sockets, so the address it connects to is
// the one that is checked. A client that resolves the name itself could be told another address.
import { request as httpsRequest } from 'node:https'
import { isIP, type LookupFunction } from 'node:net'
import { Readable } from 'node:stream'
import * as tls from 'node:tls'
import { getMainHttpClient } from '../../network/http-client'
import { readRequestBody } from '../../network/node-env-proxy-fetch'
import { wrapDecodedStream } from '../../network/node-env-proxy-request'
import { getOsTrustCa } from '../../network/node-system-ca'
import { isPublicIpAddress } from '../../network/public-ip-address'
import { NULL_BODY_STATUSES } from '../../network/readable-web-body'
import type { AddressLookup } from './oauth-endpoint-address'

type Refusal = (code: 'private-endpoint' | 'lookup-failed') => Error

/** Resolves inside the connection and refuses it when any answer is not a public address. */
function publicLookup(resolve: AddressLookup, refuse: (error: Error) => Error, refusal: Refusal) {
  const lookup: LookupFunction = (hostname, options, callback) => {
    resolve(hostname).then(
      (addresses) => {
        if (addresses.length === 0 || !addresses.every(isPublicIpAddress)) {
          callback(refuse(refusal('private-endpoint')), '')
        } else if (options.all) {
          callback(
            null,
            addresses.map((address) => ({ address, family: isIP(address) }))
          )
        } else {
          callback(null, addresses[0]!, isIP(addresses[0]!))
        }
      },
      () => callback(refuse(refusal('lookup-failed')), '')
    )
  }
  return lookup
}

let desktopCa: string[] | undefined

/** The desktop's own client is Chromium, which trusts the OS certificates; Node does not by itself. */
function desktopTrustCa(): string[] | undefined {
  if (!getMainHttpClient().proxySession() || typeof tls.getCACertificates !== 'function') {
    return undefined
  }
  try {
    desktopCa ??= [
      ...new Set([...tls.getCACertificates('default'), ...tls.getCACertificates('system')])
    ]
  } catch (error) {
    console.warn('[bot-tool-oauth] the OS certificates could not be read:', error)
  }
  return desktopCa
}

/** One https request with no redirect followed; the caller bounds its time and its body. */
export async function guardedDirectFetch(
  url: URL,
  init: RequestInit & { signal: AbortSignal },
  resolve: AddressLookup,
  refusal: Refusal
): Promise<Response> {
  const { signal } = init
  const request = new Request(url, { ...init, signal: undefined })
  const body = request.body ? await readRequestBody(request, signal) : undefined
  const headers = new Headers(request.headers)
  for (const [name, value] of [
    ['accept', '*/*'],
    ['accept-encoding', 'gzip, deflate, br'],
    ['user-agent', 'node']
  ] as const) {
    if (!headers.has(name)) {
      headers.set(name, value)
    }
  }
  const ca = (await getOsTrustCa()) ?? desktopTrustCa()
  return new Promise((settle, reject) => {
    let refused: Error | undefined
    const outgoing = httpsRequest(
      url,
      {
        agent: false,
        method: request.method,
        headers: Object.fromEntries(headers),
        lookup: publicLookup(resolve, (error) => (refused = error), refusal),
        signal,
        ...(ca ? { ca: [...ca] } : {})
      },
      (response) => {
        const answered = new Headers()
        for (let i = 0; i < response.rawHeaders.length; i += 2) {
          answered.append(response.rawHeaders[i]!, response.rawHeaders[i + 1]!)
        }
        const status = response.statusCode ?? 0
        const bodyless = NULL_BODY_STATUSES.has(status)
        if (bodyless) {
          response.resume()
        }
        const { stream } = wrapDecodedStream(response, response.headers['content-encoding'])
        settle(
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Node's web stream of a byte stream is a BodyInit; only its type names differ.
          new Response(bodyless ? null : (Readable.toWeb(stream) as ReadableStream<Uint8Array>), {
            status,
            statusText: response.statusMessage,
            headers: answered
          })
        )
      }
    )
    outgoing.on('error', (error) => reject(refused ?? error))
    outgoing.end(body)
  })
}
