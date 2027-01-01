// BAD-2314: a schedule an agent set in its own process (Claude's /loop wakeup or cron), which
// fires only while that process runs. Kept free of app imports: the Claude adapter uses the type.

export type ForkPendingSchedule = {
  kind: 'wakeup' | 'once' | 'recurring'
  /** The agent's id for a cron, so a reattached agent's own list still settles it (BAD-2360). */
  id?: string
  /** Null for a recurring one, or when the agent did not say. */
  dueAt: number | null
  /** The agent's own words for when it fires, such as "Every hour". */
  when?: string
  prompt?: string
}

const PROMPT_MAX = 60

function clip(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length > PROMPT_MAX ? `${flat.slice(0, PROMPT_MAX - 3)}...` : flat
}

function clock(at: number): string {
  return new Date(at).toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    timeZoneName: 'short'
  })
}

export function describeForkSchedule(schedule: ForkPendingSchedule): string {
  const due = schedule.dueAt === null ? '' : ` due ${clock(schedule.dueAt)}`
  const what =
    schedule.kind === 'wakeup'
      ? `/loop wakeup${due}`
      : schedule.kind === 'once'
        ? `one-time schedule${due || (schedule.when ? ` (${clip(schedule.when)})` : '')}`
        : `repeating schedule${schedule.when ? ` (${clip(schedule.when)})` : ''}`
  return schedule.prompt ? `${what} "${clip(schedule.prompt)}"` : what
}

export function describeForkSchedules(schedules: readonly ForkPendingSchedule[]): string {
  const listed = schedules.slice(0, 3).map(describeForkSchedule)
  const more = schedules.length - listed.length
  return [...listed, ...(more > 0 ? [`${more} more`] : [])].join(', ')
}
