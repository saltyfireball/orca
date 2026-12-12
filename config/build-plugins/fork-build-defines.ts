// Fork build defines, folded into electron.vite.config.ts's DARK_BUILD_DEFINES so that upstream
// file stays within its line budget.
// Fork (BAD-896): ORCA_FORK_STABLY_CLOUD_DEFAULT=on builds with upstream's cloud services on until
// the setting says otherwise; anything else is off.
export function withForkBuildDefines<T extends Record<string, string>>(
  defines: T,
  env: NodeJS.ProcessEnv = process.env
): T & { ORCA_FORK_STABLY_CLOUD_DEFAULT: string } {
  const cloudDefault = env.ORCA_FORK_STABLY_CLOUD_DEFAULT === 'on' ? 'true' : 'false'
  return { ...defines, ORCA_FORK_STABLY_CLOUD_DEFAULT: cloudDefault }
}
