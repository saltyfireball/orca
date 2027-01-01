// BAD-2352, BAD-2385: agent-browser answers a ref whose element is gone with another of the same role and name.
// It reads the whole accessibility tree for that, right after the ref's own node failed to resolve.

/** "stale ref" gives the browser_stale_ref code; after a click, agent-browser reads "element not found"
 *  as "not verified", so an action that ran is not reported as failed. */
export const DEAD_PAGE_REF_MESSAGE =
  'Stale ref: element not found. It is gone from the page, or the page drew it again. ' +
  'The command did not run. Run snapshot again and use a fresh ref.'

/** agent-browser puts the CDP method in front of a refusal it passes on. */
export function plainDeadPageRefMessage(message: string): string {
  return message.replace(
    `CDP error (Accessibility.getFullAXTree): ${DEAD_PAGE_REF_MESSAGE}`,
    DEAD_PAGE_REF_MESSAGE
  )
}

type SendCdp = (
  method: string,
  params: Record<string, unknown>,
  sessionId?: string
) => Promise<unknown>

type CdpMessage = { method: string; params?: Record<string, unknown> }

const IS_CONNECTED = 'function() { return this.isConnected }'

export class DeadPageRefGuard {
  private resolved: { backendNodeId: number; sessionId?: string; frameTreeRead: boolean } | null =
    null

  constructor(private readonly send: SendCdp) {}

  reset(): void {
    this.resolved = null
  }

  /** The check to wait for before this message is forwarded, or null when it can go at once.
   *  The desktop names only a frame of another site by session; a browser-wide client also names pages. */
  observe(
    { method, params }: CdpMessage,
    sessionId?: string,
    isPage = sessionId === undefined
  ): Promise<boolean> | null {
    if (method === 'DOM.resolveNode') {
      const id = params?.backendNodeId
      this.resolved =
        typeof id === 'number' ? { backendNodeId: id, sessionId, frameTreeRead: false } : null
      return null
    }
    // A snapshot enables these before it reads the tree.
    if (
      method === 'DOM.enable' ||
      method === 'Accessibility.enable' ||
      method.startsWith('Input.')
    ) {
      this.resolved = null
      return null
    }
    if (method === 'Page.getFrameTree' && this.resolved) {
      this.resolved.frameTreeRead = true
      return null
    }
    if (method !== 'Accessibility.getFullAXTree' || !this.resolved) {
      return null
    }
    const { frameTreeRead, ...node } = this.resolved
    this.resolved = null
    // `find role` reads the frame tree first; the fallback does so only for a ref inside a frame.
    const inFrame = !isPage || params?.frameId !== undefined
    if (node.sessionId !== sessionId || (frameTreeRead && !inFrame)) {
      return null
    }
    return this.isGone(node)
  }

  private async isGone(node: { backendNodeId: number; sessionId?: string }): Promise<boolean> {
    try {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the page's own reply, whose every field is read as optional.
      const { object } = (await this.send(
        'DOM.resolveNode',
        { backendNodeId: node.backendNodeId },
        node.sessionId
      )) as { object?: { objectId?: string } }
      if (!object?.objectId) {
        return true
      }
      const { objectId } = object
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the page's own reply, whose every field is read as optional.
      const reply = (await this.send(
        'Runtime.callFunctionOn',
        { objectId, functionDeclaration: IS_CONNECTED, returnByValue: true },
        node.sessionId
      )) as { result?: { value?: unknown } }
      void this.send('Runtime.releaseObject', { objectId }, node.sessionId).catch(() => {})
      return reply.result?.value !== true
    } catch {
      return true
    }
  }
}
