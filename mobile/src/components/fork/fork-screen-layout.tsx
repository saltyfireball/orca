// Fork (BAD-1993): every screen in its own error boundary, so a screen that throws shows the error
// screen in its own place while the header, the other screens and the host connections stay up. The
// boundary around the whole navigator stays as the net for what sits outside a screen.
import type { ReactElement } from 'react'
import { screenSideAreaLayout } from '../../layout/screen-side-area'
import { NativeScreenErrorBoundary } from '../feedback/NativeScreenRecovery'

/** Around upstream's own screen layout, which keeps the side area. */
export function forkScreenLayout(props: Parameters<typeof screenSideAreaLayout>[0]): ReactElement {
  return <NativeScreenErrorBoundary>{screenSideAreaLayout(props)}</NativeScreenErrorBoundary>
}
