// Fork (BAD-2310): the LaunchAgent text of an always-on macOS server. A job that names no ProcessType
// is background work to macOS, which slows its processor and disk use and that of all it starts.
export const INTERACTIVE_PROCESS_TYPE = `  <key>ProcessType</key>
  <string>Interactive</string>`

const ENV_BLOCK = /(<key>EnvironmentVariables<\/key>\s*<dict>)([\s\S]*?)(\s*<\/dict>)/
const ENV_ENTRY = /<key>([^<]*)<\/key>\s*<string>[^<]*<\/string>/g

/** An installed plist with the key added and all else as it is; one that names a type is left alone. */
export function withInteractiveProcessType(plist: string): string {
  return plist.includes('<key>ProcessType</key>')
    ? plist
    : plist.replace(/\s*<\/dict>\s*<\/plist>\s*$/, (end) => `\n${INTERACTIVE_PROCESS_TYPE}${end}`)
}

/** A newly rendered plist with the variables the installed one has and the new one does not set. */
export function keepLaunchAgentEnv(rendered: string, installed: string): string {
  const own = ENV_BLOCK.exec(rendered)?.[2] ?? ''
  const kept = [...(ENV_BLOCK.exec(installed)?.[2] ?? '').matchAll(ENV_ENTRY)]
    .filter(([, key]) => !own.includes(`<key>${key}</key>`))
    .map(([entry]) => `\n    ${entry}`)
  return rendered.replace(
    ENV_BLOCK,
    (_block, open: string, entries: string, close: string) =>
      `${open}${entries}${kept.join('')}${close}`
  )
}
