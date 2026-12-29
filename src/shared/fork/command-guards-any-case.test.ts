// BAD-2180: on macOS and Windows a program starts in any case, so its name is read in any case. Each
// refused row was allowed before.
import { afterEach, describe, expect, it } from 'vitest'
import { evaluateCommandGuard, type CommandGuardContext } from './command-guards-rules'

const realPlatform = process.platform

function onPlatform(platform: NodeJS.Platform): void {
  Object.defineProperty(process, 'platform', { value: platform, configurable: true })
}

afterEach(() => onPlatform(realPlatform))

const ctx: CommandGuardContext = {
  workspaceRoot: '/work/repo-a',
  home: '/home/dev',
  deleteRoots: ['/tmp'],
  protectedBranches: [],
  gitState: () => ({ current: 'feature/x', defaultBranch: 'main' }),
  off: new Set()
}

function rule(command: string): string {
  const verdict = evaluateCommandGuard(command, ctx)
  return verdict.allowed ? 'allow' : verdict.rule
}

const REFUSED: [string, string][] = [
  ['GIT push --force', 'force-push'],
  ['/BIN/RM -rf /opt/data', 'delete-outside-workspace'],
  ["BASH -c 'git push --force'", 'force-push'],
  ["/Bin/Bash -c '/BIN/RM -rf /opt/data'", 'delete-outside-workspace'],
  ['SUDO rm -rf /opt/data', 'delete-outside-workspace'],
  ['ENV A=1 Git push --force', 'force-push'],
  ['frobwrap RM -rf /opt/data', 'delete-outside-workspace'],
  ['find /opt/data -exec RM {} +', 'delete-outside-workspace'],
  ['ls | XARGS Rm -f', 'delete-outside-workspace'],
  ['DOCKER run -v /opt/data:/d alpine rm -rf /d', 'delete-outside-workspace'],
  ["BASH <<'EOF'\ngit push --force\nEOF", 'force-push'],
  ['Orca worktree rm --worktree id:abc', 'remove-worktree'],
  ['RM -rf "x', 'unreadable-command'],
  // Not the shell's own cd, so the folder of what follows is not known.
  ['CD build && rm -rf ../x', 'delete-outside-workspace']
]

describe('command names in any case (BAD-2180)', () => {
  describe.each(['darwin', 'win32'] as const)('on %s', (platform) => {
    it.each(REFUSED)('refuses %s', (command, expected) => {
      onPlatform(platform)
      expect(rule(command)).toBe(expected)
    })

    it('allows the same names where the rules allow them', () => {
      onPlatform(platform)
      for (const command of ['RM -rf build', 'GIT push', 'Echo "RM -rf /"', 'cd src && ls']) {
        expect(rule(command)).toBe('allow')
      }
    })
  })

  it.each(REFUSED)('leaves %s to its own name on Linux', (command) => {
    onPlatform('linux')
    // The programs a row writes in lower case are still read, so they are raised too.
    expect(rule(command.replace(/\b(rm|git|cd)\b/g, (word) => word.toUpperCase()))).toBe('allow')
  })

  it('keeps the case of the path in the reason', () => {
    onPlatform('darwin')
    expect(evaluateCommandGuard('RM -rf /opt/My-Data', ctx)).toMatchObject({
      reason: expect.stringContaining('/opt/My-Data')
    })
  })

  it('keeps the case of a function that runs its input', () => {
    onPlatform('darwin')
    expect(rule("Run() { bash; }; Run <<'EOF'\nrm -rf /opt/data\nEOF")).toBe(
      'delete-outside-workspace'
    )
  })

  it('drops .exe and a backslash folder on Windows only', () => {
    const commands = ['git.exe push --force', "'C:\\Git\\bin\\GIT.EXE' push --force"]
    onPlatform('win32')
    expect(commands.map(rule)).toEqual(['force-push', 'force-push'])
    onPlatform('darwin')
    expect(commands.map(rule)).toEqual(['allow', 'allow'])
  })
})
