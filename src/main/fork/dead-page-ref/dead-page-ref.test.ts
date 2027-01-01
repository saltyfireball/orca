// BAD-2352: an agent's click on a ref whose element is gone must not land on another element of the same
// name. agent-browser's own calls, in its order, go through the real proxy to a page that lost the node.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type WebSocket from 'ws'
import { translateResult } from '../../browser/agent-browser/protocol/agent-browser-bridge-result'
import { CdpWsProxy } from '../../browser/cdp/transport/cdp-ws-proxy'
import {
  connect,
  createMockWebContents,
  mockAsWebContents,
  sendAndReceive
} from '../../browser/cdp/transport/cdp-ws-proxy-test-harness'

vi.mock('electron', () => ({ webContents: { fromId: vi.fn() } }))

const DELETED = 2
const LATER = 3
const TREE = { nodes: [{ backendDOMNodeId: LATER, role: { value: 'button' } }] }

let proxy: CdpWsProxy
let client: WebSocket
let nextId = 0
/** How the page answers for the deleted node: dropped for good, or still held by a script. */
let deleted: 'dropped' | 'detached'

const call = (method: string, params: Record<string, unknown> = {}) =>
  sendAndReceive(client, { id: (nextId += 1), method, params })
const resolve = (backendNodeId: number) =>
  call('DOM.resolveNode', { backendNodeId, objectGroup: 'agent-browser' })
const readTree = (params = {}) => call('Accessibility.getFullAXTree', params)

beforeEach(async () => {
  deleted = 'dropped'
  const page = createMockWebContents()
  page.webContents.debugger.sendCommand.mockImplementation(async (method, params) => {
    if (method === 'DOM.resolveNode') {
      if (params?.backendNodeId === DELETED && deleted === 'dropped') {
        throw new Error('No node with given id found')
      }
      return { object: { objectId: `node-${String(params?.backendNodeId)}` } }
    }
    if (method === 'Runtime.callFunctionOn') {
      return { result: { value: params?.objectId !== `node-${DELETED}` } }
    }
    return method === 'Accessibility.getFullAXTree' ? TREE : {}
  })
  proxy = new CdpWsProxy(mockAsWebContents(page), () => () => {})
  client = await connect(await proxy.start())
})

afterEach(async () => {
  client.close()
  await proxy.stop()
})

describe('a ref whose element is gone', () => {
  it.each(['dropped', 'detached'] as const)('is refused when the node is %s', async (how) => {
    deleted = how
    await resolve(DELETED)
    if (how === 'detached') {
      await call('Runtime.callFunctionOn', { objectId: `node-${DELETED}` })
      await call('Runtime.releaseObject', { objectId: `node-${DELETED}` })
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the proxy's own CDP reply.
    const { error } = (await readTree()) as { error?: { message: string } }
    const stdout = JSON.stringify([
      { success: false, error: `CDP error (Accessibility.getFullAXTree): ${error?.message}` }
    ])
    expect(translateResult(stdout)).toEqual({
      ok: false,
      error: {
        code: 'browser_stale_ref',
        message: expect.stringMatching(/^Stale ref: element not found.*Run snapshot again/)
      }
    })
  })

  it('is refused inside a frame, whose session agent-browser looks up first', async () => {
    await resolve(DELETED)
    await call('Page.getFrameTree')
    expect(await readTree({ frameId: 'f1' })).toHaveProperty('error')
  })
})

describe('the tree is still read', () => {
  it('for a snapshot right after a refused ref, as in a batch', async () => {
    await resolve(DELETED)
    await readTree()
    await call('DOM.enable')
    await call('Accessibility.enable')
    await call('Page.getFrameTree')
    expect(await readTree()).toMatchObject({ result: TREE })
  })

  it('for a snapshot or `find role` after a command that removed its own element', async () => {
    await resolve(DELETED)
    await call('DOM.enable')
    expect(await readTree()).toMatchObject({ result: TREE })
    await resolve(DELETED)
    await call('Page.getFrameTree')
    expect(await readTree()).toMatchObject({ result: TREE })
  })

  it('when the element is still in the page', async () => {
    await resolve(LATER)
    expect(await readTree()).toMatchObject({ result: TREE })
  })
})
