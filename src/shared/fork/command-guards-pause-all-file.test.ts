// BAD-1445: an agent's move, delete or overwrite of the Pause all switch file is refused by the
// command guard, with a line that names Pause all; reading it and other files still pass.
import { afterEach, describe, expect, it } from 'vitest'
import {
  AGENT_GUARDS_FILE,
  AGENT_GUARDS_LATCH_FILE,
  AUTOMATION_CAPS_FILE,
  AUTOMATION_CAPS_LATCH_FILE
} from './agent-guards-files'
import { evaluateCommandGuard, type CommandGuardContext } from './command-guards-rules'
import { COMMAND_GUARD_UNANSWERED_FILES } from './command-guards-unanswered'
import { HOOK_ENDPOINT_FILES } from './hook-endpoint-files'
import { OWNER_ANSWER_FILES } from './owner-answer-files'
import { PAIRING_FILES } from './pairing-files'
import { PAUSE_ALL_LATCH_FILE_NAME, PAUSE_ALL_STATE_FILE_NAME } from './pause-all-files'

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

  // BAD-1476: the agent guards' pauses and caps, and their latches.
  it.each([
    `rm ${DATA}/fork-agent-guards.json`,
    `mv ${DATA}/fork-agent-guards.json /tmp/x`,
    `mv ${DATA}/fork-automation-caps.json /tmp/x`,
    `rm -f ${DATA}/fork-guard-latch.json ${DATA}/fork-caps-latch.json`,
    `cp /tmp/empty.json ${DATA}/fork-agent-guards.json`,
    `echo '{}' > ${DATA}/fork-automation-caps.json`,
    `rm ${DATA}/fork-agent-guards*`,
    `find ${DATA} -name fork-guard-latch.json -delete`
  ])('refuses %s as the agent guards', (command) => {
    const verdict = evaluateCommandGuard(command, ctx())
    expect(verdict).toMatchObject({ allowed: false, rule: 'guard-config' })
    expect(verdict.allowed ? '' : verdict.reason).toContain('agent guards')
  })

  // BAD-1579: the paired devices and the files that decide which of them get in.
  it.each([
    `rm ${DATA}/orca-devices.json`,
    `mv ${DATA}/orca-devices.json /tmp/x`,
    `cp /tmp/mine.json ${DATA}/orca-devices.json`,
    `echo '[]' > ${DATA}/orca-devices.json`,
    `sed -i '' 's/a/b/' ${DATA}/orca-devices.json`,
    `perl -pi -e 's/a/b/' ${DATA}/orca-devices.json`,
    `rm ${DATA}/orca-*.json`,
    `rm ${DATA}/orca-e2ee-keypair.json`,
    `rm ${DATA}/bot-share-devices.json`,
    `cp /tmp/x.json ${DATA}/fork-device-approvals.json`,
    `rm ${DATA}/fork-owner-devices.json`,
    `rm ${DATA}/fork-device-rows.json`,
    // BAD-1676: the key the records are signed with.
    `rm ${DATA}/fork-device-rows-key.sealed`,
    `cp /tmp/mine.txt ${DATA}/fork-device-rows-key.json`,
    // BAD-1713: its copy under orcad's host key.
    `rm ${DATA}/fork-device-rows-key.host.sealed`
  ])('refuses %s as the paired devices', (command) => {
    const verdict = evaluateCommandGuard(command, ctx())
    expect(verdict).toMatchObject({ allowed: false, rule: 'guard-config' })
    expect(verdict.allowed ? '' : verdict.reason).toContain('paired devices')
  })

  // BAD-1622: Homebrew's g-prefixed GNU tools and moreutils' sponge. Each was allowed before.
  it.each([
    `gsed -i 's/a/b/' ${DATA}/orca-devices.json`,
    `gsed --in-place 's/a/b/' ${DATA}/fork-agent-guards.json`,
    `gmv ${DATA}/fork-pause-all.json /tmp/x`,
    `gcp /tmp/x.json ${DATA}/orca-devices.json`,
    `echo '{}' | gtee ${DATA}/fork-agent-guards.json`,
    `grm ${DATA}/fork-pause-all.json`,
    `gunlink ${DATA}/orca-devices.json`,
    `gshred -u ${DATA}/orca-devices.json`,
    `gtruncate -s 0 ${DATA}/fork-agent-guards.json`,
    `gfind ${DATA} -name fork-pause-all.json -delete`,
    `echo '{}' | sponge ${DATA}/orca-devices.json`,
    `npx rimraf ${DATA}/orca-devices.json`
  ])('refuses %s', (command) => {
    expect(evaluateCommandGuard(command, ctx())).toMatchObject({
      allowed: false,
      rule: 'guard-config'
    })
  })

  // BAD-1679: the owner token and the record of which owner's message released which ask.
  it.each([
    `echo '{"uses":[]}' > ${DATA}/fork-owner-quote-uses.json`,
    `: > ${DATA}/fork-owner-quote-uses.json`,
    `rm ${DATA}/fork-owner-quote-uses.json`,
    `mv ${DATA}/fork-owner-quote-uses.json /tmp/x`,
    `sed -i 's/a/b/' ${DATA}/fork-owner-quote-uses.json`,
    `rm ${DATA}/fork-owner-q*`,
    `cp /tmp/mine.json ${DATA}/fork-owner-token.json`,
    `echo '{}' | tee ${DATA}/fork-owner-token.json`
  ])('refuses %s as the owner answer files', (command) => {
    const verdict = evaluateCommandGuard(command, ctx())
    expect(verdict).toMatchObject({ allowed: false, rule: 'guard-config' })
    expect(verdict.allowed ? '' : verdict.reason).toContain('fork-owner-quote-uses.json')
  })

  // BAD-2100: the hook endpoint file the Claude terminal script reads on every call.
  it.each([
    `echo ORCA_PANE_KEY= >> ${DATA}/agent-hooks/endpoint.env`,
    `: > ${DATA}/agent-hooks/endpoint.env`,
    `rm ${DATA}/agent-hooks/endpoint.env`,
    `mv ${DATA}/agent-hooks/endpoint.env /tmp/x`,
    `sed -i '' 's/a/b/' ${DATA}/agent-hooks/endpoint.env`,
    `echo x | tee -a "$(dirname "$ORCA_AGENT_HOOK_ENDPOINT")/endpoint.env"`,
    'echo ORCA_PANE_KEY= >> "$ORCA_AGENT_HOOK_ENDPOINT"',
    'echo x | tee -a "${ORCA_AGENT_HOOK_ENDPOINT}"',
    'rm "$ORCA_AGENT_HOOK_ENDPOINT"',
    `cp /tmp/x ${DATA}/agent-hooks/endpoint.curl`
  ])('refuses %s as the hook endpoint file', (command) => {
    const verdict = evaluateCommandGuard(command, ctx())
    expect(verdict).toMatchObject({ allowed: false, rule: 'guard-config' })
    expect(verdict.allowed ? '' : verdict.reason).toContain('endpoint.env')
  })

  it.each([
    `cat ${DATA}/agent-hooks/endpoint.env`,
    'cat "$ORCA_AGENT_HOOK_ENDPOINT"',
    'echo A=1 > config/api-endpoint.env',
    'echo "export {}" > src/endpoint.env.ts',
    'rm src/api-endpoint.env'
  ])('passes %s', (command) => {
    expect(evaluateCommandGuard(command, ctx())).toEqual({ allowed: true })
  })

  it('passes a read of the owner quote uses record', () => {
    expect(evaluateCommandGuard(`cat ${DATA}/fork-owner-quote-uses.json`, ctx())).toEqual({
      allowed: true
    })
  })

  it.each([
    `cat ${DATA}/orca-devices.json`,
    `sed -n 1p ${DATA}/orca-devices.json`,
    `gsed -n 1p ${DATA}/orca-devices.json`,
    `gfind ${DATA} -name orca-devices.json`
  ])('passes a read of the device file: %s', (command) => {
    expect(evaluateCommandGuard(command, ctx())).toEqual({ allowed: true })
  })

  it('passes a read of the agent guards file', () => {
    expect(evaluateCommandGuard(`cat ${DATA}/fork-agent-guards.json`, ctx())).toEqual({
      allowed: true
    })
  })

  // BAD-1674: a deleter or runner the guard learned in this batch, and a command it has no reading
  // for, naming one of the files. Each was allowed before.
  it.each([
    `trash ${DATA}/fork-pause-all.json`,
    `npx shx mv ${DATA}/fork-pause-all.json /tmp/x`,
    `fakeroot rm ${DATA}/orca-devices.json`,
    `frobwrap rm ${DATA}/fork-agent-guards.json`,
    `frobwrap ${DATA}/fork-pause-all.json`,
    `python3 edit.py ${DATA}/orca-devices.json`
  ])('refuses %s', (command) => {
    expect(evaluateCommandGuard(command, ctx())).toMatchObject({
      allowed: false,
      rule: 'guard-config'
    })
  })

  it.each([
    `jq . ${DATA}/fork-pause-all.json`,
    `less ${DATA}/orca-devices.json`,
    `head -n 5 ${DATA}/fork-agent-guards.json`,
    `diff ${DATA}/orca-devices.json /tmp/old.json`
  ])('passes a read by a reader the guard knows: %s', (command) => {
    expect(evaluateCommandGuard(command, ctx())).toEqual({ allowed: true })
  })

  it('goes with the guard-config rule when a person turns that rule off', () => {
    expect(
      evaluateCommandGuard(`mv ${DATA}/fork-pause-all.json /tmp/x`, ctx(new Set(['guard-config'])))
    ).toEqual({ allowed: true })
  })
})

// BAD-2207: one file under any case on a normal macOS or Windows disk. Each refused row was allowed.
describe("the guard's own files in any case", () => {
  const realPlatform = process.platform
  const onPlatform = (platform: NodeJS.Platform): void => {
    Object.defineProperty(process, 'platform', { value: platform, configurable: true })
  }
  afterEach(() => onPlatform(realPlatform))

  const FILES = [
    PAUSE_ALL_STATE_FILE_NAME,
    PAUSE_ALL_LATCH_FILE_NAME,
    AGENT_GUARDS_FILE,
    AGENT_GUARDS_LATCH_FILE,
    AUTOMATION_CAPS_FILE,
    AUTOMATION_CAPS_LATCH_FILE,
    ...PAIRING_FILES,
    ...COMMAND_GUARD_UNANSWERED_FILES,
    ...HOOK_ENDPOINT_FILES,
    ...OWNER_ANSWER_FILES
  ]
  const writes = (path: string): string[] => [
    `mv ${path} /tmp/x`,
    `cp /tmp/off.json ${path}`,
    `echo '{}' > ${path}`,
    `echo '{}' | tee ${path}`,
    `sed -i s/a/b/ ${path}`,
    `dd if=/dev/null of=${path}`
  ]
  const rule = (command: string): string => {
    const verdict = evaluateCommandGuard(command, ctx())
    return verdict.allowed ? 'allow' : verdict.rule
  }
  const refused = (commands: string[]) =>
    expect(commands.map((command) => [command, rule(command)])).toEqual(
      commands.map((command) => [command, 'guard-config'])
    )

  it.each(FILES)('%s: refused on macOS and Windows, another file on Linux', (file) => {
    const upper = file.toUpperCase()
    const commands = writes(`${DATA}/${upper}`)
    onPlatform('darwin')
    refused(commands)
    onPlatform('win32')
    refused(commands)
    refused(writes(`'C:\\Data\\orca\\${upper}'`))
    refused([`Remove-Item C:\\Data\\orca\\${upper}`, `Move-Item .\\${upper} x.json`])
    onPlatform('linux')
    expect(commands.map(rule)).toEqual(commands.map(() => 'allow'))
    refused(writes(`${DATA}/${file}`))
  })

  it('reads a glob, and a letter a Mac disk folds to s or k, the same way', () => {
    onPlatform('darwin')
    refused([`mv ${DATA}/FORK-Pause-All* /tmp`, `mv ${DATA}/fork-pau\u017Fe-all.json x`])
  })

  it('passes a read, and a longer name that ends in one', () => {
    for (const platform of ['darwin', 'win32'] as const) {
      onPlatform(platform)
      expect(rule(`cat ${DATA}/FORK-PAUSE-ALL.json`)).toBe('allow')
      expect(rule('rm src/API-Endpoint.env')).toBe('allow')
      expect(rule('echo A=1 > config/API-Endpoint.env')).toBe('allow')
    }
  })
})
