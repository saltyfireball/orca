// Fork headroom on upstream's CLI startup closure budget (main-chunk-budget-guard.ts). The
// profile index store worker is a CLI entry, so its closure holds the whole CLI and daemon startup
// chunks, and with them every fork line that runs there (Claude launch auth in the shell function,
// worktree ports, reclaim globs, the eager fork RPC methods). Upstream v1.4.310 alone sits about
// 1.8 KB under 3000 KiB, so the fork's share (about 13 KB minified) gets its own allowance.
export const FORK_CLI_CLOSURE_HEADROOM = 16 * 1024

// Fork headroom on upstream's unpacked main chunk count (main-chunk-groups.ts). The chat-survive
// broker (BAD-1389) is an unpacked worker, so the startup modules it shares with main get their own
// node-workers-startup chunk, which upstream v1.4.311 alone does not emit (28 unpacked chunks).
export const FORK_UNPACKED_CHUNK_HEADROOM = 1
