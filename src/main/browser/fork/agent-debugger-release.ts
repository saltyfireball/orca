// BAD-2240: a page's debugger stayed attached from an agent's first command until the tab closed. It is
// let go when the page's helper ends for lack of work, and when a person clicks or types in the page.
import { AGENT_BROWSER_IDLE_TIMEOUT_MS } from '../agent-browser/helper-process/agent-browser-process-environment'

type ReleaseHost = {
  /** The session of a guest, when it has one. */
  sessionOfGuest(guestWebContentsId: number): string | undefined
  running(sessionName: string): boolean
  /** An agent set something on the page that letting go would undo: a capture, routes, offline, headers. */
  keepsPageState(sessionName: string): boolean
  /** Runs in the page's own turn, after the commands that already wait. */
  inPageTurn(sessionName: string, work: () => Promise<void>): void
  release(sessionName: string): Promise<void>
}

let personTookPage: ((guestWebContentsId: number) => void) | null = null

/** Hook of the page control: a person's own input took the page back from the agent. */
export function forkPersonTookPage(guestWebContentsId: number): void {
  personTookPage?.(guestWebContentsId)
}

/** The helper reads the same variable, so both end together. */
function idleTimeoutMs(): number {
  const set = Number(process.env.AGENT_BROWSER_IDLE_TIMEOUT_MS?.trim())
  return Number.isFinite(set) && set > 0 ? set : AGENT_BROWSER_IDLE_TIMEOUT_MS
}

export class AgentDebuggerRelease {
  private readonly timers = new Map<string, NodeJS.Timeout>()

  constructor(private readonly host: ReleaseHost) {
    personTookPage = (guestId) => this.personTook(guestId)
  }

  /** A command of the page starts: the wait begins again. */
  used(sessionName: string): void {
    this.ended(sessionName)
    const timer = setTimeout(() => {
      if (this.host.running(sessionName)) {
        this.used(sessionName)
        return
      }
      this.timers.delete(sessionName)
      this.host.inPageTurn(sessionName, async () => {
        // A command that came first in the page's turn started a new wait.
        if (!this.timers.has(sessionName)) {
          await this.host.release(sessionName)
        }
      })
    }, idleTimeoutMs())
    timer.unref()
    this.timers.set(sessionName, timer)
  }

  ended(sessionName: string): void {
    clearTimeout(this.timers.get(sessionName))
    this.timers.delete(sessionName)
  }

  private personTook(guestId: number): void {
    const sessionName = this.host.sessionOfGuest(guestId)
    if (sessionName === undefined) {
      return
    }
    this.host.inPageTurn(sessionName, async () => {
      if (
        this.host.sessionOfGuest(guestId) === sessionName &&
        !this.host.keepsPageState(sessionName)
      ) {
        await this.host.release(sessionName)
      }
    })
  }
}
