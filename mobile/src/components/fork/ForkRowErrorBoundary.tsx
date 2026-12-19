// Fork (BAD-1993): one list row that throws while drawing hides itself instead of taking its screen,
// and every other host's rows, down with it. The crash is recorded in the phone's log (Copy report on
// the error screen reads it) without counting toward launch safe mode.
import { Component, type ComponentType, type ReactNode } from 'react'
import { recordNativeRenderError } from '../../diagnostics/native-render-log'

type RowBoundaryProps = { name: string; children: ReactNode }

export class ForkRowErrorBoundary extends Component<RowBoundaryProps, { failed: boolean }> {
  override state = { failed: false }

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true }
  }

  override componentDidCatch(error: unknown): void {
    recordNativeRenderError(error, `row/${this.props.name}`, { contained: true })
  }

  override render(): ReactNode {
    return this.state.failed ? null : this.props.children
  }
}

/** The row component, each instance inside its own row boundary. */
export function withForkRowErrorBoundary<P extends object>(
  name: string,
  Row: ComponentType<P>
): ComponentType<P> {
  function GuardedRow(props: P) {
    return (
      <ForkRowErrorBoundary name={name}>
        <Row {...props} />
      </ForkRowErrorBoundary>
    )
  }
  GuardedRow.displayName = `ForkRowGuard(${Row.displayName ?? Row.name ?? name})`
  return GuardedRow
}
