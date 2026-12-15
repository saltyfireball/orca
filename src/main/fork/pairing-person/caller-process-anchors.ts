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

/** Whether this process holds a person's terminal or login. `name` is the program's real name where
 *  the host can read it (Linux), else the one its command line gives. */
export function forkIsTerminalHost(name: string, command: string): boolean {
  const lower = name.toLowerCase()
  if (namedHost(lower)) {
    return true
  }
  // macOS: an app launched from the Dock or Finder is launchd's child (Terminal, iTerm2, editors),
  // and iTerm2's server, which keeps its shells, lives under Application Support (path with spaces).
  return /^\/.*?(\.app\/Contents\/MacOS\/|\/iTermServer-)/.test(command.trim())
}
