// Fork hooks for precheck-runner.ts, which sits at its line cap: one namespace import there brings
// BAD-1863's note of who the precheck runs for and upstream's hook command import.
export { resolveHookCommand } from '../../workspace-hooks/windows-hook-command'
export { forkNoteHostStartedChild } from './host-started-programs'
