// Fork hooks for git-exec-file.ts, which sits at its line cap: one namespace import there brings
// BAD-1720's switch and upstream's gitRunsIn import.
export { gitRunsIn } from '../../git/command-runner/host-routing/git-runs-in'
export { forkGitWithRepoProgramsOff } from './repo-programs-off'
