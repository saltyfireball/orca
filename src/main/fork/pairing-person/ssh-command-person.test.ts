// BAD-1874: `ssh HOST 'orca devices deny X'` with no terminal went at once, as the walk took any sshd
// above the CLI for a person's login. Here the test starts a real sshd on loopback (its own host and
// user keys, no root), and a real ssh client sends a command that runs a node stand-in CLI, which
// connects to the real runtime socket and calls an owner method through the admission, the
// dispatcher and forkRequireOwnerPerson.
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync, chmodSync, copyFileSync } from 'node:fs'
import { createConnection } from 'node:net'
import { tmpdir, userInfo } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { OrcaRuntimeRpcServer } from '../../runtime/rpc/server/runtime-rpc'
import { defineMethod } from '../../runtime/rpc/core'
import { STATUS_METHODS } from '../../runtime/rpc/methods/host-management/status'
import { readRuntimeMetadata } from '../../runtime/rpc/server/runtime-metadata'
import { pairingCallerReportParams } from '../../../shared/fork/pairing-caller-report-params'
import { forkRequireOwnerPerson } from './pairing-person-rpc'
import { setForkPairingPersonConfirm } from './pairing-person-gate'
import { STAND_IN_COMMAND, standInCliEnv } from './socket-cli-stand-in.test-fixture'

const SSHD = '/usr/sbin/sshd'
// BAD-2039: an account with no login shell (a CI runner's system user) cannot run a command over
// ssh at all, so the test has nothing to send it through there.
const loginShell = process.platform === 'linux' ? userInfo().shell : null
const runs =
  process.platform === 'linux' &&
  !!loginShell &&
  existsSync(loginShell) &&
  !/\/(nologin|false)$/.test(loginShell) &&
  existsSync(SSHD) &&
  existsSync('/usr/bin/ssh') &&
  existsSync('/usr/bin/ssh-keygen')

const METHODS = [
  ...STATUS_METHODS,
  defineMethod({
    name: 'test.ownerOnly',
    permission: 'host-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: z.object(pairingCallerReportParams()),
    handler: async (params, ctx) => {
      await forkRequireOwnerPerson(ctx, 'deny-device', params, 'Test.')
      return { done: true }
    }
  }),
  defineMethod({
    name: 'test.read',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: null,
    handler: async () => ({ read: true })
  })
]

let dir: string
let port: number
let sshd: ChildProcess | null = null
let server: OrcaRuntimeRpcServer

function run(file: string, args: string[], env: NodeJS.ProcessEnv = process.env) {
  return new Promise<string>((resolve) =>
    execFile(file, args, { env, timeout: 20_000 }, (_error, stdout, stderr) =>
      resolve(`${stdout}${stderr}`)
    )
  )
}

function listening(): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = createConnection({ host: '127.0.0.1', port }, () => {
      socket.destroy()
      resolve(true)
    })
    socket.on('error', () => resolve(false))
  })
}

beforeAll(async () => {
  if (!runs) {
    return
  }
  dir = mkdtempSync(join(tmpdir(), 'orca-ssh-person-'))
  await run('/usr/bin/ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', join(dir, 'host')])
  await run('/usr/bin/ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', join(dir, 'user')])
  copyFileSync(join(dir, 'user.pub'), join(dir, 'authorized_keys'))
  chmodSync(join(dir, 'authorized_keys'), 0o600)
  port = 20_000 + Math.floor(Math.random() * 30_000)
  writeFileSync(
    join(dir, 'sshd_config'),
    [
      `Port ${port}`,
      'ListenAddress 127.0.0.1',
      `HostKey ${join(dir, 'host')}`,
      `AuthorizedKeysFile ${join(dir, 'authorized_keys')}`,
      `PidFile ${join(dir, 'sshd.pid')}`,
      'UsePAM no',
      'StrictModes no',
      'PasswordAuthentication no',
      'AcceptEnv STAND_IN_*'
    ].join('\n')
  )
  sshd = spawn(SSHD, ['-D', '-e', '-f', join(dir, 'sshd_config')], { stdio: 'ignore' })
  for (let i = 0; i < 100 && !(await listening()); i++) {
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}, 30_000)

afterAll(() => {
  sshd?.kill('SIGTERM')
  if (dir) {
    rmSync(dir, { recursive: true, force: true })
  }
})

afterEach(async () => {
  setForkPairingPersonConfirm(null)
  vi.unstubAllEnvs()
  await server?.stop()
})

/** `ssh [-tt] 127.0.0.1 <stand-in CLI calling method>`, as an agent with a key would send it. */
async function overSsh(method: string, terminal: boolean): Promise<Record<string, unknown>> {
  const userDataPath = mkdtempSync(join(dir, 'data-'))
  server = new OrcaRuntimeRpcServer({
    runtime: new OrcaRuntimeService(),
    methods: METHODS,
    userDataPath,
    enableWebSocket: false
  })
  await server.start()
  const { transports, authToken } = readRuntimeMetadata(userDataPath)!
  const env = standInCliEnv(transports[0]!.endpoint, { id: method, authToken, method, params: {} })
  const output = await run(
    '/usr/bin/ssh',
    [
      ...(terminal ? ['-tt'] : ['-T']),
      '-i',
      join(dir, 'user'),
      '-p',
      String(port),
      '-o',
      'BatchMode=yes',
      '-o',
      'StrictHostKeyChecking=no',
      '-o',
      'UserKnownHostsFile=/dev/null',
      '-o',
      'LogLevel=ERROR',
      '-o',
      'SendEnv=STAND_IN_*',
      '127.0.0.1',
      STAND_IN_COMMAND
    ],
    { ...process.env, ...env }
  )
  const json = /\{.*\}/s.exec(output)
  if (!json) {
    throw new Error(`no reply over ssh: ${output}`)
  }
  return JSON.parse(json[0]) as Record<string, unknown>
}

const refusal = (response: Record<string, unknown>) =>
  (response.error as { message?: string } | undefined)?.message ?? ''

describe.runIf(runs)('an orca owner command sent over a real ssh', () => {
  it('with no terminal is refused with no window', async () => {
    const response = await overSsh('test.ownerOnly', false)
    expect(response.ok).toBe(false)
    expect(refusal(response)).toMatch(
      /^Refused: .*the orca CLI in a command sent over ssh with no terminal/
    )
  })

  it('with no terminal asks the person in the window, and goes on their yes', async () => {
    let asked = ''
    setForkPairingPersonConfirm(async (ask) => {
      asked = ask.askedBy
      return true
    })
    expect(await overSsh('test.ownerOnly', false)).toMatchObject({
      ok: true,
      result: { done: true }
    })
    expect(asked).toMatch(/sent over ssh with no terminal/)
  })

  it('with a terminal (an interactive login, or ssh -t) goes at once', async () => {
    expect(await overSsh('test.ownerOnly', true)).toMatchObject({
      ok: true,
      result: { done: true }
    })
  })

  it('a read with no terminal works as before', async () => {
    expect(await overSsh('test.read', false)).toMatchObject({ ok: true, result: { read: true } })
  })
})
