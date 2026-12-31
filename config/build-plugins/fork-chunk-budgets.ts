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

// The same chunk counts in upstream's total main chunk budget (main-chunk-groups.ts), which since
// v1.4.313 leaves it no room (the fork's main build made 94 against 93).
export const FORK_TOTAL_CHUNK_HEADROOM = FORK_UNPACKED_CHUNK_HEADROOM

// Fork headroom on upstream's count of chunks loaded before the app is ready (main-chunk-groups.ts),
// which v1.4.329 fills to its limit of 27. The fork's release repository names (fork-release-repo.ts)
// are read by the app and by a worker, which gives them a chunk of their own (1.9 KB).
export const FORK_PRE_WHEN_READY_CHUNK_HEADROOM = 1

// Fork headroom on upstream's journal SQL reader worker closure budget (main-chunk-budget-guard.ts).
// The fork's journal code shares its closure; with upstream v1.4.313 the fork's main build came to
// 2,683,613 bytes there against 2600 KiB, about 21 KB over; with v1.4.315, 2,697,741 bytes
// (about 34 KB over); with v1.4.316, 2,703,893 bytes (about 40 KB over); with v1.4.317, 2,780,644
// bytes (about 118 KB over: upstream's own scanner and worker shared chunks grew about 66 KB, and
// upstream v1.4.317 alone is 2,571,340), so the allowance was 128 KiB;
// with v1.4.320, 2,861,536 bytes (about 195 KB over: about 70 KB more, spread over the shared chunks
// it already had, no new one), so it is 208 KiB.
// BAD-2151: the fork's app hooks load on ready, so their modules left the startup chunks it shares:
// 2,815,068 bytes, under upstream's budget by 932, so it was 32 KiB; with v1.4.328, 2,862,294 (about
// 35 KB over 2760 KiB), so it is 40 KiB.
export const FORK_JOURNAL_READER_CLOSURE_HEADROOM = 40 * 1024

// The same shared code in the journal SQL worker's closure: with upstream v1.4.322 the fork's main
// build came to 2,918,981 bytes there against 2850 KiB, 581 over (upstream alone is 2,709,511); with
// v1.4.324, 2,938,643, about 20 KB over (upstream alone is 2,739,624), so it was 32 KiB; with
// v1.4.326, 3,022,045, about 101 KB over, so it was 128 KiB. BAD-2151 took it to 2,830,966, 87 KB
// under (upstream alone is 2,791,429), so it has none now. The bots database worker, the desktop
// backend entry and the count of chunks loaded before the app is ready need none since then either.

// Small workers load the same shared chunks. With upstream v1.4.328 the fork's main build came to
// 1,058,157 bytes in the Codex project trust worker against 1032 KiB (1,389 over) and 527,588 in the
// Warp theme parser against 512 KiB (3,300 over). The worktree catalog worker has 562 bytes left.
export const FORK_SHARED_CHUNK_WORKER_HEADROOM = 8 * 1024
