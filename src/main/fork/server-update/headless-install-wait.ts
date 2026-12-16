// BAD-1876 (FORK.md "Server updates"): on a supervised server (orcad), upstream's updater.install
// restarted the server as soon as its terminals allowed it, cutting any chat in the middle of a
// turn. The desktop's install waits for those chats (BAD-1227) through the restart guard's hooks,
// which orcad never installed. This is the same hook on orcad, with the outside-install rules of
// BAD-1211 and BAD-1261: only a chat the restart cuts holds it, and past the install cap
// (forkServerUpdateInstallCapMinutes) only such a chat inside a tool call. Restart Now and Stop
// Waiting (fork.updateInstallWait.resolve) end the wait. Keep electron out of this file.
import type { RemoteServerUpdateInstallWait } from '../../../shared/remote-runtime/host-catalog/remote-server-update'
import type { ForkServerInstallWaitChat } from '../../../shared/fork/server-update-wire'
import {
  createInstallDeferral,
  forkServerInstallWaitStep,
  type InstallWaitTurns
} from './server-install-wait'
import type { ForkRestartGuardHooks } from '../restart-guard/restart-guard-hooks'

const POLL_MS = 5_000
const NAMES = 3
const SOURCE = 'updater.install'

export type HeadlessInstallWaitDeps = {
  turns: () => InstallWaitTurns
  inToolCall: (sessionId: string) => Promise<boolean>
  capMinutes: () => number
  waitMinutes: () => number
  now: () => number
  pollMs?: number
  record?: Parameters<typeof forkServerInstallWaitStep>[1]['record']
}

export type HeadlessInstallWait = Pick<
  ForkRestartGuardHooks,
  'guardRemoteInstall' | 'remoteInstallWaiting' | 'resolveRemoteInstallWait'
> & { stop: () => void }

function waitOf(chats: readonly { name: string }[]): RemoteServerUpdateInstallWait {
  return {
    chats: chats.length,
    terminals: 0,
    names: chats
      .map((chat) => chat.name)
      .filter((name) => name !== '')
      .slice(0, NAMES)
  }
}

export function createHeadlessInstallWait(deps: HeadlessInstallWaitDeps): HeadlessInstallWait {
  const deferral = createInstallDeferral()
  let pending: (() => void) | null = null
  let waiting: RemoteServerUpdateInstallWait | null = null
  let timer: ReturnType<typeof setInterval> | null = null
  let polling = false

  const end = (): (() => void) | null => {
    const install = pending
    pending = null
    waiting = null
    if (timer) {
      clearInterval(timer)
      timer = null
    }
    return install
  }
  const step = (name: 'start' | 'check' | 'go') =>
    forkServerInstallWaitStep(
      { step: name, source: SOURCE },
      {
        turns: deps.turns,
        inToolCall: deps.inToolCall,
        waitMinutes: deps.waitMinutes(),
        capMinutes: deps.capMinutes(),
        deferral,
        now: deps.now,
        ...(deps.record && { record: deps.record })
      }
    )
  const holding = (chats: readonly ForkServerInstallWaitChat[]): void => {
    if (pending) {
      waiting = waitOf(chats)
    }
  }
  const poll = async (): Promise<void> => {
    if (polling || !pending) {
      return
    }
    polling = true
    try {
      const checked = await step('check')
      if (checked.busy > 0) {
        holding(checked.chats)
        return
      }
      const go = await step('go')
      if (go.busy > 0) {
        holding(go.chats)
        return
      }
      end()?.()
    } catch (error) {
      console.warn('[server-update] install wait check failed', error)
    } finally {
      polling = false
    }
  }

  return {
    guardRemoteInstall: (install) => {
      if (pending) {
        // A second ask joins the wait already on.
        pending = install
        return waiting
      }
      const { cut } = deps.turns()
      if (cut.length === 0) {
        deferral.since = null
        install()
        return null
      }
      pending = install
      waiting = waitOf(cut)
      void step('start').then(
        (started) => holding(started.chats),
        () => {}
      )
      timer = setInterval(() => void poll(), deps.pollMs ?? POLL_MS)
      timer.unref?.()
      return waiting
    },
    remoteInstallWaiting: () => waiting,
    resolveRemoteInstallWait: (choice) => {
      if (!pending) {
        return false
      }
      const install = end()
      if (choice === 'now') {
        deferral.since = null
        install?.()
      }
      return true
    },
    stop: () => {
      end()
    }
  }
}
