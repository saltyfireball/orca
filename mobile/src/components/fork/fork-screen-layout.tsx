// Fork (BAD-1993): every screen in its own error boundary, so a screen that throws shows the error
// screen in its own place while the header, the other screens and the host connections stay up. The
// boundary around the whole navigator stays as the net for what sits outside a screen.
import type { ReactElement, ReactNode } from 'react'
import { NativeScreenErrorBoundary } from '../feedback/NativeScreenRecovery'

export function forkScreenLayout({ children }: { children: ReactNode }): ReactElement {
  return <NativeScreenErrorBoundary>{children}</NativeScreenErrorBoundary>
}
