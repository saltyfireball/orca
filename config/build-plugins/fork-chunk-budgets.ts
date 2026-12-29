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

// Fork headroom on upstream's journal SQL reader worker closure budget (main-chunk-budget-guard.ts).
// The fork's journal code shares its closure; with upstream v1.4.313 the fork's main build came to
// 2,683,613 bytes there against 2600 KiB, about 21 KB over; with v1.4.315, 2,697,741 bytes
// (about 34 KB over); with v1.4.316, 2,703,893 bytes (about 40 KB over); with v1.4.317, 2,780,644
// bytes (about 118 KB over: upstream's own scanner and worker shared chunks grew about 66 KB, and
// upstream v1.4.317 alone is 2,571,340), so the allowance was 128 KiB;
// with v1.4.320, 2,861,536 bytes (about 195 KB over: about 70 KB more, spread over the shared chunks
// it already had, no new one), so it was 208 KiB; with v1.4.327, 3,035,536 bytes, about 7 KB past
// that (upstream alone is 2,791,551), so it is 224 KiB.
export const FORK_JOURNAL_READER_CLOSURE_HEADROOM = 224 * 1024

// The same shared code in the journal SQL worker's closure: with upstream v1.4.322 the fork's main
// build came to 2,918,981 bytes there against 2850 KiB, 581 over (upstream alone is 2,709,511); with
// v1.4.324, 2,938,643, about 20 KB over (upstream alone is 2,739,624), so it was 32 KiB; with
// v1.4.326, 3,022,045, about 101 KB over (upstream alone is 2,791,429; the fork's own new modules
// there are under 3 KB, the rest is upstream code in the shared chunks), so it was 128 KiB; with
// v1.4.327, 3,051,903, about 2 KB past that (upstream alone is 2,809,272, 18 KB more than v1.4.326),
// so it is 144 KiB.
export const FORK_JOURNAL_WORKER_CLOSURE_HEADROOM = 144 * 1024

// The same shared code in the bots database worker: with v1.4.326, 1,741,059 bytes against 1700 KiB,
// 259 over (upstream alone is 1,496,153).
export const FORK_BOTS_DB_WORKER_CLOSURE_HEADROOM = 16 * 1024

// Fork headroom on the desktop backend entry (new in upstream v1.4.324). It imports the same modules
// as upstream's, but shares the startup chunks, which hold every module the fork's app hooks load
// before the app is ready (main-index-hooks.ts): 3,801,977 bytes against 3.5 MiB, about 132 KB over
// (upstream alone is 1,911,219). With v1.4.326, 4,043,897, about 365 KB over (upstream alone is
// 1,935,295): upstream's new code in the startup chunks, such as its Rust PTY host.
export const FORK_BACKEND_CLOSURE_HEADROOM = 400 * 1024

// Fork headroom on the main chunks loaded before the app is ready (main-chunk-groups.ts). Fork
// startup code reaches three chunks upstream loads later (chat survive, yaml, the light worker
// helpers); v1.4.322 alone loads 25 (two new ones for the plugin host), so the fork loads 28;
// v1.4.326 alone loads 26 (its login shell chunk), so the fork loads 29.
export const FORK_PRE_WHEN_READY_CHUNK_HEADROOM = 2
