import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { findSystemSsh } from '../../ssh/system-transport/system-ssh-binary'
import { spawnSystemSshCommand } from '../../ssh/system-transport/system-ssh-command'
import {
  withHostProcessBootstrap,
  dropInheritedOrcaIdentityEnv
} from '../../ipc/pty/host-env/host-process-bootstrap'
import { OSC7577_TOKEN_ENV } from './osc7577-token-env'

it('is dropped from the environment orcad and the terminal daemon start with', () => {
  const env = { PATH: '/usr/bin', OSC7577_TOKEN: 'inherited-token-aaaaaaaaaaaaaaaaaaaa' }
  withHostProcessBootstrap('orcad-main', dropInheritedOrcaIdentityEnv, env)
  expect(env).toEqual({ PATH: '/usr/bin' })
})

describe.skipIf(process.platform === 'win32' || !findSystemSsh())(
  'the OSC 7577 token and ssh',
  () => {
    let dir = ''
    let close: (() => void) | null = null
    afterEach(() => {
      close?.()
      close = null
      delete process.env[OSC7577_TOKEN_ENV]
      rmSync(dir, { recursive: true, force: true })
    })

    it("never reaches Orca's own ssh process, so no SendEnv can forward it", async () => {
      dir = mkdtempSync(join(tmpdir(), 'osc7577-ssh-'))
      const envFile = join(dir, 'proxy.env')
      const configFile = join(dir, 'ssh_config')
      // A config that would forward the token if ssh had it.
      writeFileSync(configFile, 'SendEnv OSC7577_TOKEN\n')
      process.env[OSC7577_TOKEN_ENV] = 'inherited-token-aaaaaaaaaaaaaaaaaaaa'
      // ssh's ProxyCommand inherits ssh's own environment; it records it and never answers.
      const channel = spawnSystemSshCommand(
        {
          id: 'token-target',
          label: 'token-target',
          source: 'manual',
          host: 'orca-unreachable.invalid',
          port: 22,
          username: 'orca',
          systemSshConnectionReuse: false,
          proxyCommand: `/bin/sh -c 'env > "${envFile}.tmp" && mv "${envFile}.tmp" "${envFile}"; exec sleep 300'`
        },
        'true',
        { configFile, nonInteractive: true, closeStdin: true }
      )
      close = () => channel.close()
      channel.stderr.resume()
      channel.resume()
      const env = await vi.waitFor(() => readFileSync(envFile, 'utf8'), {
        timeout: 5_000,
        interval: 25
      })
      expect(env).toContain('PATH=')
      expect(env).not.toContain(OSC7577_TOKEN_ENV)
    })
  }
)
