// Fork (BAD-2319): renewed sign-ins whose save failed wait in memory with their owners. A quit asks
// each owner to save once more, since the next run would start from a refresh token already spent.
const savers = new Set<() => Promise<void>>()

export function onSaveUnsavedSignIns(save: () => Promise<void>): void {
  savers.add(save)
}

/** One more try for every unsaved sign-in; never rejects. */
export async function saveUnsavedSignIns(): Promise<void> {
  await Promise.allSettled([...savers].map((save) => save()))
}

/** Says a save failed by the error's code alone: its text could quote what was being written. */
export function warnUnsavedSignIn(source: string, error: unknown): void {
  const code = error instanceof Error && 'code' in error ? ` (${String(error.code)})` : ''
  console.warn(`[${source}] a renewed sign-in could not be saved${code}; kept in memory to retry`)
}
