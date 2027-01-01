// BAD-2342 (FORK.md): removing a server never waits for its host. A step that is still signing in over SSH has
// done nothing there yet, so the removal ends that wait instead of queueing behind it.
const removing = new Map<string, number>()
const waiting = new Map<string, Set<(error: Error) => void>>()

const removedError = (): Error => new Error('Stopped: this server is being removed.')

/** The SSH sign-in of a managed server's step, given up when the server is removed meanwhile. */
export async function forkSignInUnlessRemoved<T>(
  environmentId: string,
  signIn: () => Promise<T>
): Promise<T> {
  if (removing.has(environmentId)) {
    throw removedError()
  }
  let giveUp!: (error: Error) => void
  const removed = new Promise<never>((_, reject) => {
    giveUp = reject
  })
  const waits = waiting.get(environmentId) ?? new Set()
  waiting.set(environmentId, waits.add(giveUp))
  try {
    return await Promise.race([signIn(), removed])
  } finally {
    waits.delete(giveUp)
    if (waits.size === 0 && waiting.get(environmentId) === waits) {
      waiting.delete(environmentId)
    }
  }
}

/** Runs the removal with every sign-in to its host given up, those queued ahead of it included. */
export async function forkRemoveWithoutHost<T>(
  environmentId: string,
  remove: () => Promise<T>
): Promise<T> {
  removing.set(environmentId, (removing.get(environmentId) ?? 0) + 1)
  waiting.get(environmentId)?.forEach((giveUp) => giveUp(removedError()))
  try {
    return await remove()
  } finally {
    const left = (removing.get(environmentId) ?? 1) - 1
    if (left > 0) {
      removing.set(environmentId, left)
    } else {
      removing.delete(environmentId)
    }
  }
}
