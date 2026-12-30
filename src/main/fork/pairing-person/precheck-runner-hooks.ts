import { windowsCmdShellEnv } from '@orca/process-host/windows-system-binary'

// Fork hooks for precheck-runner.ts, which sits at its line cap: one namespace import there brings
// BAD-1863's note of who the precheck runs for and upstream's hook command import.
export { resolveHookCommand } from '../../workspace-hooks/windows-hook-command'
export { forkNoteHostStartedChild } from './host-started-programs'
/** BAD-2259: a precheck inherits no host credential and no owner token. */
export { processEnvWithoutAgentSession } from '#shared/agent-launch/startup/parent-agent-session-env'

/** BAD-2222: on Windows a precheck runs in cmd.exe, whose bare names must not start a checkout's file. */
export const precheckShellEnv = (env: NodeJS.ProcessEnv): NodeJS.ProcessEnv =>
  process.platform === 'win32' ? windowsCmdShellEnv('cmd.exe', env) : env
