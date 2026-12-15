// BAD-1821: on a packaged macOS build the orca CLI itself runs inside an .app (the `Orca Agents`
// helper, or the app's own executable as node), and macOS names a process by its command line. The
// CLI's row (hop 0) is the real packaged command line here, so a rule that reads any program inside
// an .app as a person's terminal cannot take the CLI, or a copy of it this app relaunches, for one.
import { afterEach, describe, expect, it } from 'vitest'
import {
  forkCallerProcessAgent,
  setForkCallerProcessRead,
  type CallerProcess
} from './caller-process-tree'
import { registerPty, unregisterPty } from '../../memory/pty-registry'

const APP = '/Applications/Orca.app/Contents'
const CLI_JS = `${APP}/Resources/app.asar.unpacked/out/cli/index.js`
const AGENTS = `${APP}/Helpers/Orca Agents.app/Contents/MacOS/Orca Agents`
// The packaged CLI as `ps -o command=` shows it, and its ELECTRON_RUN_AS_NODE fallback.
const PACKAGED_CLI = `${AGENTS} ${CLI_JS} devices deny sample-code`
const ELECTRON_CLI = `${APP}/MacOS/Orca ${CLI_JS} devices deny sample-code`
const LAUNCHD = '/sbin/launchd'

/** CLI (pid 7000) -> rows..., the last one's parent pid 1 (launchd). macOS rows carry no executable. */
function chain(cli: string, ...rows: string[]): void {
  const table = new Map<number, CallerProcess>()
  const all = [cli, ...rows]
  all.forEach((command, index) => {
    const pid = 7000 + index
    table.set(pid, { ppid: index === all.length - 1 ? 1 : pid + 1, command })
  })
  setForkCallerProcessRead(async (pid) => table.get(pid) ?? null)
}

afterEach(() => {
  setForkCallerProcessRead(null)
})

describe('a packaged macOS orca CLI', () => {
  it.each([
    ['below a wrapper adopted by launchd', PACKAGED_CLI, ['/bin/bash wrapper.sh']],
    [
      'below a wrapper whose parent is the launchd row',
      PACKAGED_CLI,
      ['/bin/bash wrapper.sh', LAUNCHD]
    ],
    ['whose own parent is launchd', PACKAGED_CLI, []],
    ['whose own parent is the launchd row', PACKAGED_CLI, [LAUNCHD]],
    ['run by the app executable, whose own parent is launchd', ELECTRON_CLI, []],
    [
      'relaunched by a copy of the CLI below an adopted wrapper',
      PACKAGED_CLI,
      [`${AGENTS} ${CLI_JS} agent run`, '/bin/sh -c orca']
    ],
    [
      'below a wrapper that names an app program as an argument',
      PACKAGED_CLI,
      [`/bin/sh ${APP}/MacOS/Orca`]
    ]
  ])('%s reads as an agent', async (_name, cli, rows) => {
    chain(cli, ...rows)
    expect(await forkCallerProcessAgent(7000)).toMatch(/detached/)
  })

  it.each([
    [
      'Terminal.app',
      [
        '-zsh',
        'login -pf alex',
        '/System/Applications/Utilities/Terminal.app/Contents/MacOS/Terminal'
      ]
    ],
    ['iTerm2', ['-zsh', '/Users/alex/Library/Application Support/iTerm2/iTermServer-3.5.4 /tmp/s']],
    [
      'an editor launched from the Dock',
      [
        '/bin/zsh -il',
        '/Applications/Sample Editor.app/Contents/Frameworks/Sample Editor Helper (Plugin).app/Contents/MacOS/Sample Editor Helper (Plugin) --type=utility',
        '/Applications/Sample Editor.app/Contents/MacOS/Sample Editor'
      ]
    ],
    ['an ssh login', ['-zsh', 'sshd: alex@ttys001', 'sshd: alex [priv]', '/usr/sbin/sshd -i']],
    ['tmux', ['-zsh', 'tmux new -s work']],
    [
      "Orca's terminal host",
      [
        '/bin/zsh -il',
        `/Users/alex/Library/Application Support/Orca/daemon-host/macos/terminal-host-ab12/app.noindex/Orca Agents.app/Contents/MacOS/Orca Agents ${APP}/Resources/app.asar.unpacked/out/main/daemon-entry.js`
      ]
    ]
  ])("in a person's shell in %s goes at once", async (_name, rows) => {
    chain(PACKAGED_CLI, ...rows, LAUNCHD)
    expect(await forkCallerProcessAgent(7000)).toBeNull()
  })

  it("in a person's shell in an Orca pane goes at once", async () => {
    chain(PACKAGED_CLI, '/bin/zsh -il', '/bin/sh')
    registerPty({
      ptyId: 'pty-1821-mac',
      worktreeId: null,
      sessionId: null,
      paneKey: null,
      pid: 7001
    })
    try {
      expect(await forkCallerProcessAgent(7000)).toBeNull()
    } finally {
      unregisterPty('pty-1821-mac')
    }
  })
})
