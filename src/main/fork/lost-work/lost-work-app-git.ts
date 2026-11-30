// The app's git runner for the fork's read-only git questions (lost work, worker cleanup and
// archive, command guards). It passes stdin on: `hash-object --stdin-paths` reads its paths there
// (BAD-1165: without it every leftover file read as dirty).
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import type { LostWorkGit } from './lost-work-git'

export const appLostWorkGit: LostWorkGit = async (args, options) =>
  (await gitExecFileAsync(args, { cwd: options.cwd, signal: options.signal, stdin: options.stdin }))
    .stdout
