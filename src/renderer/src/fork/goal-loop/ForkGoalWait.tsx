// Goal loop (FORK.md, BAD-2121) in the renderer: a short "waits for PR #12" after the tab title and on
// the sidebar row of an agent whose goal waits, in the muted text those rows already use.
import React from 'react'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import type { ForkGoalWaiting } from '../../../../shared/fork/goal-loop-wire'
import { formatLimitResumeClock } from '../../../../shared/fork/limit-resume'
import { sleeperChatSessionId } from '../../../../shared/fork/sleepers-ps-sources'
import { useForkGoalWaiting } from './goal-wait-store'

function label({ kind, prNumber }: ForkGoalWaiting, t: Translate): string {
  return kind === 'command'
    ? t('fork.goalWait.command', 'goal waits')
    : t('fork.goalWait.pullRequest', 'goal waits for PR #{{number}}', { number: prNumber })
}

function hint({ kind, until }: ForkGoalWaiting, t: Translate): string {
  const time = formatLimitResumeClock(until, Date.now())
  switch (kind) {
    case 'checks':
      return t(
        'fork.goalWait.checksHint',
        'Its goal waits for the checks of the pull request, until {{time}} at the latest.',
        { time }
      )
    case 'review':
      return t(
        'fork.goalWait.reviewHint',
        'Its goal waits for a review of the pull request, until {{time}} at the latest.',
        { time }
      )
    case 'command':
      return t(
        'fork.goalWait.commandHint',
        'The check of its goal says to wait, until {{time}} at the latest.',
        { time }
      )
  }
}

function Mark({
  waiting,
  className
}: {
  waiting: ForkGoalWaiting | null
  className: string
}): React.JSX.Element | null {
  const t = useTranslate()
  return waiting ? (
    <span
      className={`shrink-0 text-[11px] text-muted-foreground ${className}`}
      title={hint(waiting, t)}
      data-fork-goal-wait=""
    >
      {label(waiting, t)}
    </span>
  ) : null
}

/** After a tab's title: a native chat by session id, a terminal tab by any of its panes. */
export function ForkGoalWaitTabMark({
  tabId,
  sessionId
}: {
  tabId: string
  sessionId: string | undefined
}): React.JSX.Element | null {
  return (
    <Mark
      waiting={useForkGoalWaiting(sessionId ? { id: sessionId } : { tabId })}
      className="mr-1"
    />
  )
}

/** A dashboard or worktree card agent row. */
export function ForkGoalWaitRowMark({
  agent
}: {
  agent: { paneKey: string }
}): React.JSX.Element | null {
  const id = sleeperChatSessionId(agent.paneKey) ?? agent.paneKey
  return <Mark waiting={useForkGoalWaiting({ id })} className="inline-flex items-center px-1" />
}
