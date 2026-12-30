// BAD-2248: a late refusal may only ask its second question while the panel still shows its worktree.
import { useCallback, useLayoutEffect, useRef } from 'react'

export function useIsWorktreeShown(worktreeId: string | null): (id: string | null) => boolean {
  const shownRef = useRef<string | null>(null)
  useLayoutEffect(() => {
    shownRef.current = worktreeId
    return () => {
      shownRef.current = null
    }
  }, [worktreeId])
  return useCallback((id) => id !== null && shownRef.current === id, [])
}
