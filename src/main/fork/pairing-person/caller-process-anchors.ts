// BAD-1821 (FORK.md "Pairing and device approval need a person", the process tree): a shell an
// agent left running in the background outlives its command and is adopted by init, systemd or
// launchd. A person's own terminal reaches those too, through the program that holds it, so the walk
// names the healthy endings: one of these above the CLI before the adopter makes the chain a person's.
// Keep electron out of this file: orcad loads it.

/** Programs that start a person's shell: logins, terminal programs and editors that host one. */
const TERMINAL_HOSTS = new Set([
  // Logins and remote logins.
  'login',
  'sshd',
  'sshd-session',
  'mosh-server',
  // Sessions a person keeps (FORK.md names these as a limit: an agent may start one too).
  'tmux',
  'screen',
  // Orca's own terminal host, which outlives the app on purpose.
  'orca-terminal-host',
  // Terminal programs.
  'gnome-terminal-server',
  'gnome-terminal',
  'kgx',
  'ptyxis',
  'ptyxis-agent',
  'konsole',
  'yakuake',
  'xterm',
  'uxterm',
  'urxvt',
  'rxvt',
  'st',
  'alacritty',
  'kitty',
  'wezterm',
  'wezterm-gui',
  'wezterm-mux-server',
  'foot',
  'footclient',
  'ghostty',
  'tilix',
  'xfce4-terminal',
  'mate-terminal',
  'lxterminal',
  'qterminal',
  'terminology',
  'sakura',
  'tilda',
  'contour',
  'rio',
  'warp',
  'warp-terminal',
  'tabby',
  'hyper',
  // Editors with a terminal of their own.
  'code',
  'code-insiders',
  'codium',
  'cursor',
  'windsurf',
  'zed',
  'zed-editor'
])

// Linux keeps 15 characters of a program's name (comm).
const COMM_LENGTH = 15

function namedHost(name: string): boolean {
  if (TERMINAL_HOSTS.has(name)) {
    return true
  }
  return (
    name.length === COMM_LENGTH &&
    [...TERMINAL_HOSTS].some((host) => host.length > COMM_LENGTH && host.startsWith(name))
  )
}

// The orca CLI's entry, as the packaged app (`app.asar.unpacked/out/cli/index.js`) and a checkout run it.
const ORCA_CLI_ENTRY = /(^|[\s/])out\/cli\/index\.js(\s|$)/

// macOS: an app launched from the Dock or Finder is launchd's child (Terminal, iTerm2, editors), and
// iTerm2's server, which keeps its shells, lives under Application Support (path with spaces). The
// path is the program's own, the first word of the command line: no ` /` (a later argument) before
// the bundle, so `sh /Applications/X.app/Contents/MacOS/x` is sh.
const MAC_APP_PROGRAM = /^\/(?:(?! \/).)*?(\.app\/Contents\/MacOS\/|\/iTermServer-)/

// BAD-1874: an ssh login is a person's only with a terminal; `ssh HOST 'orca ...'` has none.
const SSH_LOGINS = new Set(['sshd', 'sshd-session'])

/** Whether this process is an ssh login, which holds a person's terminal only when its session has one. */
export function forkIsSshLogin(name: string): boolean {
  return SSH_LOGINS.has(name.toLowerCase())
}

/** Whether this process holds a person's terminal or login. `name` is the program's real name where
 *  the host can read it (Linux), else the one its command line gives. BAD-1874: the .app rule is
 *  macOS's alone; on Linux any process may name itself with such a path. */
export function forkIsTerminalHost(
  name: string,
  command: string,
  platform: NodeJS.Platform = process.platform
): boolean {
  // BAD-1821: Orca's own executables running the orca CLI hold no terminal. On a packaged macOS build
  // the CLI runs as `.../Orca Agents.app/Contents/MacOS/Orca Agents .../out/cli/index.js` (or the
  // app's own executable with ELECTRON_RUN_AS_NODE), which the .app rule below would take for one.
  if (ORCA_CLI_ENTRY.test(command)) {
    return false
  }
  const lower = name.toLowerCase()
  if (namedHost(lower)) {
    return true
  }
  return platform === 'darwin' && MAC_APP_PROGRAM.test(command.trim())
}
