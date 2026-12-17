// Fork hooks for upstream's restart-agent-pane-in-place.ts, which sits at max-lines (v1.4.313
// merge, BAD-1940): the restart variable (BAD-1673) and two of that file's own imports, through one
// import line there.
export { forkPaneRestartEnv } from './claude-account-switch-resume'
export { isRemoteRuntimePtyId } from '../../../shared/remote-runtime/remote-runtime-pty-id'
export { replacedPaneBindingState } from '../../persistence/loading-store/terminal-bindings/replaced-pane-binding'
