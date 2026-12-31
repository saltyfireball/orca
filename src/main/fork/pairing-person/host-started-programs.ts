// BAD-1863 (FORK.md "Pairing and device approval need a person", programs the host starts): the
// walk up from the orca CLI ended as a person at this host's own process, so an automation's
// precheck, a git hook of the host's own commit or a setup script read as the owner. A walk that
// reaches the host now reads as the host running a program for somebody; a starter named here says
// for whom. Keep electron out of this file: orcad loads it.
import { AsyncLocalStorage } from 'node:async_hooks'
import type { ChildProcess } from 'node:child_process'
import type { Automation } from '../../../shared/automations/automation-definition'
import { automationRunLabel } from '../../../shared/fork/automation-maker'
import { automationVoiceOf } from '../automation-maker/automation-maker-scope'

/** Who a program the host starts runs for: `person` only when a person asked for it. */
export type HostStarter = { what: string; person: boolean }

const scope = new AsyncLocalStorage<HostStarter>()
const started = new Map<number, HostStarter>()

/** Runs `run` so a program it starts (through `forkNoteHostStartedChild`) is named as `starter`'s. */
export function forkRunAsHostStarter<T>(starter: HostStarter, run: () => T): T {
  return scope.run(starter, run)
}

/** A precheck runs for whoever made its automation; an agent's edit a person allowed is the agent's. */
export function forkPrecheckStarter(
  automation: Pick<Automation, 'name' | 'forkMaker' | 'forkEditedBy' | 'createdBy'>
): HostStarter {
  const maker = automationVoiceOf(automation)
  return {
    what: `the precheck of ${automationRunLabel({ name: automation.name, maker })}`,
    person: maker.kind === 'owner'
  }
}

/** Upstream hook (automation-dispatch-request.ts): runs a precheck as its automation's maker. */
export function forkRunPrecheckAsMaker<T>(
  automation: Parameters<typeof forkPrecheckStarter>[0],
  run: () => T
): T {
  return forkRunAsHostStarter(forkPrecheckStarter(automation), run)
}

/** Upstream hook (automation-dispatch-request.ts, BAD-2108): whether a bot automation's precheck runs
 *  as that bot. One that another bot's agent, a plugin or an unnamed caller made or last changed keeps
 *  running as no chat, or its maker would act in a connected app as a bot it is not. */
export function forkPrecheckMayBeBot(
  automation: Parameters<typeof forkPrecheckStarter>[0],
  botId: string
): boolean {
  const maker = automationVoiceOf(automation)
  switch (maker.kind) {
    case 'owner':
    case 'owner-token':
    case 'orca':
    case 'teammate':
      // Upstream refuses a Member's precheck; a teammate with full access may have the bot run one.
      return true
    case 'agent':
      return maker.deputy !== undefined || maker.botId === botId
    default:
      return false
  }
}

/** Upstream hook: names a child the host just started under the current starter, until it exits. */
export function forkNoteHostStartedChild(child: ChildProcess): void {
  const starter = scope.getStore()
  const pid = child.pid
  if (!starter || !pid) {
    return
  }
  started.set(pid, starter)
  child.once('exit', () => {
    if (started.get(pid) === starter) {
      started.delete(pid)
    }
  })
}

/** The starter of the host's own child `pid`, if one was named. */
export function forkHostStarterOf(pid: number): HostStarter | undefined {
  return started.get(pid)
}
