// Fork (BAD-1381): the build default for upstream's cloud services (BAD-896) as a compile-time
// define. electron-vite reads ORCA_FORK_STABLY_CLOUD_DEFAULT for the app; the headless server
// bundle is built by esbuild and has to carry the same value, or a server built under `on` reads
// the default as off and cannot sign in to Orca Cloud.
export function forkStablyCloudDefineLiteral(env = process.env) {
  return env.ORCA_FORK_STABLY_CLOUD_DEFAULT === 'on' ? 'true' : 'false'
}

export function forkStablyCloudDefine(env = process.env) {
  return { ORCA_FORK_STABLY_CLOUD_DEFAULT: forkStablyCloudDefineLiteral(env) }
}
