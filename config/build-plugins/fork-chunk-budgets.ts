// Fork headroom on upstream's CLI startup closure budget (main-chunk-budget-guard.ts). The
// profile index store worker is a CLI entry, so its closure holds the whole CLI and daemon startup
// chunks, and with them every fork line that runs there (Claude launch auth in the shell function,
// worktree ports, reclaim globs, the eager fork RPC methods). Upstream v1.4.310 alone sits about
// 1.8 KB under 3000 KiB, so the fork's share (about 13 KB minified) gets its own allowance.
export const FORK_CLI_CLOSURE_HEADROOM = 16 * 1024
