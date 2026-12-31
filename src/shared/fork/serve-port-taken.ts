// BAD-2335 (FORK.md "A taken port does not stop an always-on server"): how a server tells its
// supervisor that another program has its --port. Keep this free of imports: orcad's entry loads it.

/** EX_UNAVAILABLE. Any other failed start keeps its own code and counts as a failure. */
export const SERVE_PORT_TAKEN_EXIT_CODE = 69

const codeOf = (error: unknown): unknown =>
  error instanceof Error && 'code' in error ? error.code : undefined

/** Only a port in use: one this user may not open (EACCES) never frees itself. */
export function forkServePortTakenExitCode(error: unknown): number | null {
  return codeOf(error) === 'pinned_port_unavailable' &&
    error instanceof Error &&
    codeOf(error.cause) === 'EADDRINUSE'
    ? SERVE_PORT_TAKEN_EXIT_CODE
    : null
}
