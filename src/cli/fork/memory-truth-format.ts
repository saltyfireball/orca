// SLRM-2099: `orca diagnostics memory` prints the same whole-tree numbers as the resource popover
// (--json already carries them as `forkTruth`).
import type { MemorySnapshot } from '../../shared/diagnostics/process-stats-types'
import {
  formatForkBytes as bytes,
  type ForkMemoryBreakdown,
  type ForkMemoryTruth,
  type ForkSessionMemory
} from '../../shared/fork/memory-truth'

function breakdown(b: ForkMemoryBreakdown): string {
  return `agent ${bytes(b.agent)}, tools ${bytes(b.tools)}, shells ${bytes(b.shells)}, other ${bytes(b.other)}`
}

type SessionGroup = {
  title: string
  memory: number
  breakdown: ForkMemoryBreakdown | null
  sessions: readonly ForkSessionMemory[]
}

function groupLines(group: SessionGroup): string[] {
  return [
    `  ${group.title}: ${bytes(group.memory)}${group.breakdown ? ` (${breakdown(group.breakdown)})` : ''}`,
    ...group.sessions.map((x) => {
      const label = x.kind === 'chat' ? `chat ${x.provider ?? ''}`.trim() : 'terminal'
      const detached = x.orphanCount > 0 ? `, ${x.orphanCount} detached` : ''
      return `    ${label} ${x.sessionId} pid ${x.pid}: ${bytes(x.memory)} in ${x.processCount} processes${detached} (${breakdown(x.breakdown)})`
    })
  ]
}

export function formatForkMemoryTruth(truth: ForkMemoryTruth): string {
  const { status, app } = truth
  const lines = ['', `orcaTotal: ${bytes(truth.grandTotal)} (${truth.metric}, whole process trees)`]
  lines.push(
    `app: ${bytes(app.total)} (electron ${bytes(app.electron)}, helpers ${bytes(app.helpers)}, terminal host ${bytes(app.terminalHost)})`
  )
  const system = status.system
  if (system) {
    const parts = [`used ${bytes(system.used)} of ${bytes(system.total)}`]
    if (system.compressed !== null) {
      parts.push(`compressed ${bytes(system.compressed)}`)
    }
    if (system.swapUsed !== null) {
      parts.push(`swap ${bytes(system.swapUsed)}`)
    }
    parts.push(`pressure ${system.pressure}`)
    lines.push(`system: ${parts.join(', ')}`)
  }
  const s = status.settings
  const thresholds = [
    s.warnPressure === 'off' ? null : `pressure ${s.warnPressure}`,
    s.warnSwapGb > 0 ? `swap ${s.warnSwapGb} GB` : null
  ].filter((part): part is string => part !== null)
  lines.push(
    `warning: ${status.over ? `over (${status.reasons.join(', ')})` : 'no'}; threshold ${thresholds.join(' or ') || 'off'}; new agents ${status.launchesPaused ? 'paused' : status.launchesHeld ? 'queued' : 'allowed'}`
  )
  const sessions: SessionGroup[] = [
    ...truth.workspaces.map((w) => ({
      title: w.repoName ? `${w.repoName} / ${w.worktreeName}` : w.worktreeName,
      memory: w.memory,
      breakdown: w.breakdown,
      sessions: w.sessions
    })),
    ...(truth.unattributed.length > 0
      ? [
          {
            title: '(no workspace)',
            memory: truth.unattributed.reduce((sum, x) => sum + x.memory, 0),
            breakdown: null,
            sessions: truth.unattributed
          }
        ]
      : [])
  ]
  if (sessions.length > 0) {
    lines.push('workspaces:')
  }
  lines.push(...sessions.flatMap(groupLines))
  // BAD-1678: a teammate's terminals and chats are in orcaTotal and in no workspace above.
  const teammates = truth.teammates ?? []
  if (teammates.length > 0) {
    const total = teammates.reduce((sum, teammate) => sum + teammate.memory, 0)
    lines.push(`teammates: ${bytes(total)}`)
    lines.push(
      ...teammates.flatMap((teammate) =>
        groupLines({
          title: teammate.name || '(teammate)',
          memory: teammate.memory,
          breakdown: null,
          sessions: teammate.sessions
        })
      )
    )
  }
  return lines.join('\n')
}

/** Upstream's text plus the fork section when the runtime sent one. */
export function withForkMemoryTruth<Snapshot extends Pick<MemorySnapshot, 'forkTruth'>>(
  format: (snapshot: Snapshot) => string
): (snapshot: Snapshot) => string {
  return (snapshot) =>
    snapshot.forkTruth
      ? `${format(snapshot)}\n${formatForkMemoryTruth(snapshot.forkTruth)}`
      : format(snapshot)
}
