// BAD-2385 (FORK.md "A browser action on an element that is gone"): agent-browser starts a server's
// Chromium itself, so nothing of Orca's sits between the two. This relay does: it passes every CDP
// message on as it came and puts the desktop's own DeadPageRefGuard on the ones it asks about.
import { randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import WebSocket, { WebSocketServer } from 'ws'
import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { parseCdpClientCommand } from '../../../browser/cdp/transport/cdp-client-command'
import { verifyCdpProxyUpgrade } from '../../../browser/cdp/transport/cdp-loopback-request-guard'
import {
  DEAD_PAGE_REF_MESSAGE,
  DeadPageRefGuard
} from '../../../browser/cdp/transport/dead-page-ref'

// A whole page's screenshot or a recorded body crosses in one message.
const SOCKET_OPTIONS = { maxPayload: 1024 * 1024 * 1024, perMessageDeflate: false } as const
/** Above any id the helper reaches, and still a number Chromium accepts. */
const FIRST_OWN_ID = 1_000_000_000

const Reply = lazyZodSchema(() =>
  z.object({
    id: z.number().optional(),
    result: z.unknown().optional(),
    error: z.object({ message: z.string() }).optional()
  })
)
const Attached = lazyZodSchema(() => z.object({ sessionId: z.string() }))

type GuardedChromiumRelay = { port: number; path: string; close: () => void }

/** Serves `chromiumUrl` again on a loopback port, under a path only its reader knows. */
export async function startGuardedChromiumRelay(
  chromiumUrl: string
): Promise<GuardedChromiumRelay> {
  const token = randomBytes(32).toString('hex')
  let port = 0
  const http = createServer((_request, response) => {
    response.writeHead(404)
    response.end()
  })
  const sockets = new WebSocketServer({
    server: http,
    ...SOCKET_OPTIONS,
    verifyClient: ({ req }, done) => verifyCdpProxyUpgrade(req, port, token, done)
  })
  sockets.on('connection', (client) => relayClient(client, chromiumUrl))
  await new Promise<void>((resolve, reject) => {
    http.once('error', reject)
    http.listen(0, '127.0.0.1', resolve)
  })
  const address = http.address()
  port = typeof address === 'object' && address ? address.port : 0
  return {
    port,
    path: `/${token}`,
    close: () => {
      for (const client of sockets.clients) {
        client.terminate()
      }
      sockets.close()
      http.close()
    }
  }
}

function relayClient(client: WebSocket, chromiumUrl: string): void {
  const chromium = new WebSocket(chromiumUrl, SOCKET_OPTIONS)
  const early: string[] = []
  const toChromium = (text: string): void => {
    if (chromium.readyState === WebSocket.CONNECTING) {
      early.push(text)
    } else {
      chromium.send(text)
    }
  }

  let nextId = FIRST_OWN_ID
  const own = new Map<number, { resolve: (result: unknown) => void; reject: (e: Error) => void }>()
  const ask = (method: string, params: object, sessionId?: string): Promise<unknown> =>
    new Promise((resolve, reject) => {
      const id = (nextId += 1)
      own.set(id, { resolve, reject })
      toChromium(JSON.stringify({ id, method, params, sessionId }))
    })
  const guard = new DeadPageRefGuard(ask)
  /** Sessions the helper asked for are whole pages; the others are frames of other sites. */
  const pages = new Set<string>()
  const attaching = new Set<number>()

  client.on('message', (data) => {
    const text = data.toString()
    const { command } = parseCdpClientCommand(JSON.parse(text))
    if (!command) {
      toChromium(text)
      return
    }
    const { id, method, sessionId } = command
    if (method === 'Target.attachToTarget') {
      attaching.add(id)
    }
    // The helper opens every command with this; the desktop resets its guard at the same point.
    if (method === 'Browser.getVersion') {
      guard.reset()
    }
    const isPage = sessionId === undefined || pages.has(sessionId)
    const gone = guard.observe(command, sessionId, isPage)
    if (!gone) {
      toChromium(text)
      return
    }
    void gone.then((isGone) => {
      if (isGone) {
        const error = { code: -32000, message: DEAD_PAGE_REF_MESSAGE }
        client.send(JSON.stringify({ id, sessionId, error }))
      } else {
        toChromium(text)
      }
    })
  })

  /** Whether the reply was for this relay. Most messages are passed on unread. */
  const takeReply = (data: WebSocket.RawData): boolean => {
    if (own.size === 0 && attaching.size === 0) {
      return false
    }
    const { id, result, error } = Reply.parse(JSON.parse(data.toString()))
    if (id === undefined) {
      return false
    }
    if (attaching.delete(id)) {
      const attached = Attached.safeParse(result)
      if (attached.success) {
        pages.add(attached.data.sessionId)
      }
      return false
    }
    const waiter = own.get(id)
    own.delete(id)
    if (error) {
      waiter?.reject(new Error(error.message))
    } else {
      waiter?.resolve(result)
    }
    return waiter !== undefined
  }
  chromium.on('open', () => {
    for (const text of early.splice(0)) {
      chromium.send(text)
    }
  })
  chromium.on('message', (data, isBinary) => {
    if (!takeReply(data)) {
      client.send(data, { binary: isBinary })
    }
  })

  const end = (): void => {
    for (const waiter of own.values()) {
      waiter.reject(new Error('The browser connection closed.'))
    }
    own.clear()
    client.terminate()
    chromium.terminate()
  }
  for (const socket of [client, chromium]) {
    socket.on('close', end)
    // `close` follows; an unhandled one would end the relay and the browser with it.
    socket.on('error', () => {})
  }
}
