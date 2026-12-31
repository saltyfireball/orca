// BAD-2310: the always-on Mac server is not background work to macOS. Real plist files in a temporary
// home and the real `orca serve service install`, with a stand-in service manager.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { installServeService } from '../../../cli/server/serve-service'
import { raiseLaunchAgentPriority } from './launch-agent-priority'

const PROCESS_TYPE = '  <key>ProcessType</key>\n  <string>Interactive</string>\n'
const OWN_ENV = '    <key>MY_PROXY</key>\n    <string>http://proxy.example &amp; co</string>\n'

let home: string
let userDataPath: string
let plistPath: string

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'launch-agent-priority-'))
  userDataPath = join(home, 'Library', 'Application Support', 'orca')
  mkdirSync(join(home, 'Library', 'LaunchAgents'), { recursive: true })
  mkdirSync(userDataPath, { recursive: true })
})
afterEach(() => rmSync(home, { recursive: true, force: true }))

async function install(platform: NodeJS.Platform = 'darwin'): Promise<string> {
  const app = join(home, 'Blackfish.app', 'Contents', 'Resources', 'bin')
  mkdirSync(app, { recursive: true })
  writeFileSync(join(app, 'orca'), '#!/bin/sh\n', { mode: 0o755 })
  const result = await installServeService(
    { command: join(app, 'orca'), port: '6768', dryRun: false },
    {
      platform,
      env: { PATH: '/usr/bin:/bin', HOME: home, ORCA_USER_DATA_PATH: userDataPath },
      homeDir: home,
      uid: 501,
      run: async () => ({ code: 0, out: '' })
    }
  )
  plistPath = String(result.unitPath)
  return readFileSync(plistPath, 'utf8')
}

/** The plist an earlier version wrote, with a variable its owner added. */
async function installedBefore(): Promise<string> {
  const before = (await install())
    .replace(PROCESS_TYPE, '')
    .replace('  </dict>\n  <key>RunAtLoad', `${OWN_ENV}  </dict>\n  <key>RunAtLoad`)
  expect(before).toContain(OWN_ENV)
  expect(before).not.toContain('ProcessType')
  writeFileSync(plistPath, before)
  return before
}

it('installs a server that macOS runs at full speed', async () => {
  expect(await install()).toContain(PROCESS_TYPE)
})

it('keeps the variables of an older plist when it is installed again', async () => {
  await installedBefore()
  const again = await install()
  expect(again).toContain(PROCESS_TYPE)
  expect(again).toContain(OWN_ENV)
  expect(again.match(/<key>PATH<\/key>/g)).toHaveLength(1)
  expect(await install()).toBe(again)
})

it('adds only the key to an older plist after an update, once', async () => {
  const before = await installedBefore()
  const lookup = { platform: 'darwin', homeDir: home, userDataPath } as const
  expect(await raiseLaunchAgentPriority(lookup)).toBe(plistPath)
  const raised = readFileSync(plistPath, 'utf8')
  expect(raised.replace(PROCESS_TYPE, '')).toBe(before)
  expect(raised).toContain(PROCESS_TYPE)
  expect(await raiseLaunchAgentPriority(lookup)).toBeNull()

  // Another profile's server and a type its owner chose are not touched.
  const chosen = before.replace(
    '  <key>RunAtLoad',
    '  <key>ProcessType</key>\n  <string>Standard</string>\n  <key>RunAtLoad'
  )
  writeFileSync(plistPath, chosen)
  expect(await raiseLaunchAgentPriority(lookup)).toBeNull()
  writeFileSync(plistPath, before)
  expect(
    await raiseLaunchAgentPriority({ ...lookup, userDataPath: join(home, 'other') })
  ).toBeNull()
  expect(readFileSync(plistPath, 'utf8')).toBe(before)
})

it('leaves the Linux unit as it was', async () => {
  const unit = await install('linux')
  expect(unit).toContain('ExecStart=')
  expect(unit).not.toContain('ProcessType')
  expect(
    await raiseLaunchAgentPriority({ platform: 'linux', homeDir: home, userDataPath })
  ).toBeNull()
})
