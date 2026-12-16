// Fork (BAD-1869): `orca <url>` is what Orca terminals on a headless or paired server run as
// BROWSER. A tool that runs BROWSER (gh auth login --web, a device sign-in, a dev server's
// --open) reads a non-zero exit as "no browser" and may stop or try another, so this form
// always prints the address first and always exits 0, even when no window opened the page.
// `orca open-url --url` keeps upstream's exit status.
import { escapeTerminalControlCharacters } from '../../shared/terminal/output/terminal-control-character-escape'

/** Whether the CLI was run as BROWSER: the URL as the only argument (cli-main's shorthand). */
export function forkIsBrowserCall(rawArgs: readonly string[] | undefined): boolean {
  return rawArgs?.length === 1 && /^https?:\/\//i.test(rawArgs[0] ?? '')
}

/** Runs open-url; as BROWSER, prints the address and turns a failure into a note on stderr. */
export async function forkOpenUrlAsBrowser(
  rawArgs: readonly string[] | undefined,
  url: string,
  open: () => Promise<void>
): Promise<void> {
  if (!forkIsBrowserCall(rawArgs)) {
    return open()
  }
  // The URL comes from whatever process ran BROWSER, so keep its control bytes off the terminal.
  process.stdout.write(`Opening ${escapeTerminalControlCharacters(url, true)}\n`)
  try {
    await open()
  } catch (error) {
    // The message already ends with "Open it in a browser yourself: <url>".
    const message = error instanceof Error ? error.message : String(error)
    process.stderr.write(`${escapeTerminalControlCharacters(message)}\n`)
  }
}
