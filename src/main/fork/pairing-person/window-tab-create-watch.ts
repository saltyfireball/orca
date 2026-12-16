// BAD-1862 (FORK.md "Pairing and device approval need a person", a pane an agent typed into): a tab an
// RPC call asks the window to open is spawned by the window, outside the call, so the reply's tab id
// is noted under the call (forkNoteWindowTabCreated) and the window's spawn in that tab is marked.
// runtime-desktop-surface.ts imports this file and is in the CLI's type-check graph, so it imports only
// the caller context, never terminal-agent-typed.ts (whose terminal registry brings the host along).
// Keep electron out of this file: orcad loads it.
import type {
  RendererReply,
  RendererRequest,
  RuntimeDesktopSurface
} from '../../runtime/construction/runtime-desktop-surface'
import { forkPaneStarterJudge, forkWindowTabCreated } from './pane-starter-context'

/** The renderer requests that open a terminal tab the window then spawns. */
export const FORK_WINDOW_TAB_CREATE_CHANNELS: ReadonlySet<string> = new Set([
  'terminal:requestTabCreate'
])

const watched = new WeakMap<RuntimeDesktopSurface, RuntimeDesktopSurface>()

export function forkWatchWindowTabCreates(surface: RuntimeDesktopSurface): RuntimeDesktopSurface {
  const known = watched.get(surface)
  if (known) {
    return known
  }
  const wrapped: RuntimeDesktopSurface = {
    ...surface,
    requestRenderer: async <T extends RendererReply>(
      windowId: number,
      request: RendererRequest
    ) => {
      const reply = await surface.requestRenderer<T>(windowId, request)
      const tabId = (reply as { tabId?: unknown } | null)?.tabId
      if (
        FORK_WINDOW_TAB_CREATE_CHANNELS.has(request.channel) &&
        typeof tabId === 'string' &&
        forkPaneStarterJudge()
      ) {
        forkWindowTabCreated(tabId)
      }
      return reply
    }
  }
  watched.set(surface, wrapped)
  return wrapped
}
