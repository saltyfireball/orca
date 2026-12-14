// Worktree ports (FORK.md, SLRM-2383): the setup script env hook upstream's setup-hook-env-vars.ts
// calls. The port service registers its answer here when a host installs it, so a process that
// never installs it (the terminal daemon) does not load the service, and gets what the service
// itself answers there: no ports (the main chunk budgets, BAD-1581).
type SetupEnvFor = (worktreeId: string | null | undefined) => Record<string, string>

let setupEnvFor: SetupEnvFor | null = null

export function setForkWorktreePortSetupEnv(next: SetupEnvFor): void {
  setupEnvFor = next
}

/** Setup and archive script env; empty when off, not installed, or when no workspace is named. */
export function forkWorktreePortSetupEnvFor(
  worktreeId: string | null | undefined
): Record<string, string> {
  return setupEnvFor?.(worktreeId) ?? {}
}
