// FORK.md "Windows hook tokens" (BAD-2327): the Windows form of posix-hook-curl-config.ts. curl gets
// the hook and launch tokens from a config file, so no other program reads them on its command line.

type WindowsHookCurlConfig = {
  /** Before anything turns delayed expansion on: a `!` in the script's folder stays literal here. */
  claim: string[]
  /** Leaves ORCA_HOOK_CURL_CFG undefined when no file could be written; then nothing is posted. */
  write: string[]
  remove: string[]
}

/** `env` reads a variable in the expansion mode the script is in when it writes the file. */
export function windowsHookCurlConfig(
  env: (name: string) => string,
  options: { launchToken: boolean }
): WindowsHookCurlConfig {
  const claimed = env('ORCA_HOOK_CURL_DIR')
  const file = `${claimed}\\curl.cfg`
  const published = env('ORCA_AGENT_HOOK_CURL_CONFIG')
  // Orca's own endpoint.curl holds no launch token, so it serves only a post without one.
  const noLaunchToken = options.launchToken ? 'if not defined ORCA_AGENT_LAUNCH_TOKEN ' : ''
  return {
    // Beside the hook script, in the user's own folder; %TEMP% may be one that every user reads.
    claim: ['set "ORCA_HOOK_CURL_STEM=%~dp0curl-%RANDOM%-%RANDOM%"'],
    write: [
      'set "ORCA_HOOK_CURL_CFG="',
      'set "ORCA_HOOK_CURL_DIR="',
      `${noLaunchToken}if defined ORCA_AGENT_HOOK_CURL_CONFIG if exist "${published}" set "ORCA_HOOK_CURL_CFG=${published}"`,
      // Two hooks of one second draw the same %RANDOM%; only one of them can make a folder.
      `if not defined ORCA_HOOK_CURL_CFG for /L %%i in (1,1,9) do if not defined ORCA_HOOK_CURL_DIR (mkdir "${env('ORCA_HOOK_CURL_STEM')}-%%i" 2>nul && set "ORCA_HOOK_CURL_DIR=${env('ORCA_HOOK_CURL_STEM')}-%%i")`,
      'if defined ORCA_HOOK_CURL_DIR (',
      `  >"${file}" echo header = "X-Orca-Agent-Hook-Token: ${env('ORCA_AGENT_HOOK_TOKEN')}"`,
      ...(options.launchToken
        ? [`  >>"${file}" echo data-urlencode = "launchToken=${env('ORCA_AGENT_LAUNCH_TOKEN')}"`]
        : []),
      ') 2>nul',
      `if defined ORCA_HOOK_CURL_DIR if exist "${file}" set "ORCA_HOOK_CURL_CFG=${file}"`
    ],
    remove: [
      `if defined ORCA_HOOK_CURL_DIR del "${file}" >nul 2>nul`,
      `if defined ORCA_HOOK_CURL_DIR rmdir "${claimed}" >nul 2>nul`
    ]
  }
}
