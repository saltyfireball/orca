// Goal loop (FORK.md, BAD-2121): the waiting goals main reports, held once for every mark.
// Subscribes to main only while some mark is mounted.
import { useSyncExternalStore } from 'react'
import type { ForkGoalWaiting, ForkWaitingGoal } from '../../../../shared/fork/goal-loop-wire'

let goals: readonly ForkWaitingGoal[] = []
const listeners = new Set<() => void>()
let unsubscribeMain: (() => void) | null = null
let pushes = 0

function apply(next: readonly ForkWaitingGoal[]): void {
  goals = next
  listeners.forEach((listener) => listener())
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  const api = window.api?.forkGoalWaits
  if (!unsubscribeMain && api) {
    unsubscribeMain = api.onChanged((next) => {
      pushes += 1
      apply(next)
    })
    const before = pushes
    void api
      .list()
      // A push that arrived meanwhile is newer than this answer.
      .then((next) => pushes === before && apply(next))
      .catch(() => {})
  }
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0) {
      unsubscribeMain?.()
      unsubscribeMain = null
    }
  }
}

/** The wait of a native chat, of an agent row's pane, or of any pane of a terminal tab. */
export function useForkGoalWaiting(subject: {
  id?: string
  tabId?: string
}): ForkGoalWaiting | null {
  return useSyncExternalStore(
    subscribe,
    () =>
      goals.find(
        (goal) =>
          (subject.id && goal.id === subject.id) ||
          (subject.tabId && goal.kind === 'terminal' && goal.id.startsWith(`${subject.tabId}:`))
      )?.waiting ?? null
  )
}
