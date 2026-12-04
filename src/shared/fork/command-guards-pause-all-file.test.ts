// BAD-1445: an agent's move, delete or overwrite of the Pause all switch file is refused by the
// command guard, with a line that names Pause all; reading it and other files still pass.
import { describe, expect, it } from 'vitest'
import { evaluateCommandGuard, type CommandGuardContext } from './command-guards-rules'

const DATA = '"/Users/someone/Library/Application Support/orca"'

const ctx = (off: CommandGuardContext['off'] = new Set()): CommandGuardContext => ({
  workspaceRoot: '/work/repo-a',
  home: '/Users/someone',
  deleteRoots: ['/tmp', '/private/tmp'],
  protectedBranches: [],
  gitState: () => ({ current: 'feature/x', defaultBranch: 'main' }),
  off
})

describe('the Pause all switch file', () => {
  it.each([
    `mv ${DATA}/fork-pause-all.json /tmp/x`,
    `mv ~/x/fork-pause-all.json ~/x/y.json`,
    `cd ${DATA} && mv fork-pause-all.json elsewhere`,
    `rm ${DATA}/fork-pause-all.json`,
    `rm -f ${DATA}/fork-stop-latch.json`,
    `cd /tmp && rm fork-pause-all.json`,
    `unlink ${DATA}/fork-pause-all.json`,
    `mv ${DATA}/fork-pause-all* /tmp`,
    `rm ${DATA}/fork-*.json`,
    `cp /tmp/off.json ${DATA}/fork-pause-all.json`,
    `truncate -s 0 ${DATA}/fork-pause-all.json`,
    `dd if=/dev/null of=${DATA}/fork-pause-all.json`,
    `find ${DATA} -name fork-pause-all.json -delete`,
    `echo '{}' > ${DATA}/fork-pause-all.json`,
    `printf x >| fork-stop-latch.json`,
    `bash -c 'mv ~/data/fork-pause-all.json /tmp'`
  ])('refuses %s', (command) => {
    const verdict = evaluateCommandGuard(command, ctx())
    expect(verdict).toMatchObject({ allowed: false, rule: 'guard-config' })
    expect(verdict.allowed ? '' : verdict.reason).toContain('Pause all')
  })

  it.each([
    `cat ${DATA}/fork-pause-all.json`,
    `ls -la ${DATA}`,
    `find ${DATA} -name fork-pause-all.json`,
    'mv build/a.json build/b.json',
    'rm -rf build/*',
    'rm fork-notes.md',
    'orca pause-status'
  ])('passes %s', (command) => {
    expect(evaluateCommandGuard(command, ctx())).toEqual({ allowed: true })
  })

  it('goes with the guard-config rule when a person turns that rule off', () => {
    expect(
      evaluateCommandGuard(`mv ${DATA}/fork-pause-all.json /tmp/x`, ctx(new Set(['guard-config'])))
    ).toEqual({ allowed: true })
  })
})
