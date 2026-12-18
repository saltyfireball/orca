// BAD-1963: a workspace of a project whose remote owner has a GitHub account set gets that account's
// token as GH_TOKEN, read by upstream's own resolver (`gh auth token --user`) from a stand-in gh on
// PATH; every other workspace keeps gh's active login. The spawn and chat launch hooks are checked
// by source, as for the fork's other stock-file hooks.
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Repo } from '../../../shared/repository/repo-types'
import { invalidateGhAccountTokenCache } from '../../github/accounts/gh-account-token'
import {
  forkStructuredLaunchEnvs,
  forkWithGitHubAccountEnv,
  installForkGitHubOwnerAccounts
} from './github-owner-account-env'

const GH = `#!/bin/sh
if [ "$1 $2 $3" = "auth token --help" ]; then echo "  -u, --user string   The account to output the token for"; exit 0; fi
if [ "$1 $2" = "auth token" ] && [ "$4" = "work-login" ] && [ "$6" = "github.com" ]; then echo "tok-work"; exit 0; fi
if [ "$1 $2" = "auth token" ] && [ "$4" = "project-login" ] && [ "$6" = "github.com" ]; then echo "tok-project"; exit 0; fi
echo "no oauth token found for $6 account $4" >&2
exit 1
`

let bin: string

function repo(id: string, remote: string, extra: Partial<Repo> = {}): Repo {
  return {
    id,
    path: `/work/${id}`,
    displayName: id,
    badgeColor: '#000000',
    addedAt: 0,
    gitRemoteIdentity: {
      canonicalKey: remote,
      remoteName: 'origin',
      remoteUrl: `https://${remote}.git`
    },
    ...extra
  } as Repo
}

const repos = [
  repo('work', 'github.com/acme-corp/widgets'),
  repo('mine', 'github.com/someone/dotfiles'),
  repo('bound', 'github.com/acme-corp/tools', {
    ghAccount: { host: 'github.com', user: 'project-login' }
  }),
  repo('remote', 'github.com/acme-corp/infra', { connectionId: 'ssh-1' }),
  repo('stale', 'github.com/old-org/thing')
]
let settings: Record<string, unknown> = {}

const ambient: Record<string, string> = { PATH: '/usr/bin', GITHUB_TOKEN: 'ambient', TERM: 'xterm' }
const none: Record<string, string> = {}

describe.skipIf(process.platform === 'win32')('GitHub account per owner (BAD-1963)', () => {
  beforeAll(() => {
    bin = mkdtempSync(join(tmpdir(), 'fork-gh-owner-'))
    writeFileSync(join(bin, 'gh'), GH)
    chmodSync(join(bin, 'gh'), 0o755)
    vi.stubEnv('PATH', `${bin}${delimiter}${process.env.PATH ?? ''}`)
    installForkGitHubOwnerAccounts({ getSettings: () => settings, getRepos: () => repos })
  })

  afterAll(() => {
    installForkGitHubOwnerAccounts(null)
    vi.unstubAllEnvs()
    rmSync(bin, { recursive: true, force: true })
  })

  beforeEach(() => {
    invalidateGhAccountTokenCache()
    settings = { forkGitHubOwnerAccounts: { 'acme-corp': 'work-login', 'old-org': 'gone-login' } }
  })

  it("gives a configured owner's workspace that account's GH_TOKEN and drops the ambient one", async () => {
    const env = await forkWithGitHubAccountEnv({ ...ambient }, 'work::/work/work-feature')
    expect(env).toEqual({ PATH: '/usr/bin', TERM: 'xterm', GH_TOKEN: 'tok-work' })
  })

  it('gives a chat launched in that workspace the same token', async () => {
    const launch = await forkStructuredLaunchEnvs({ ...ambient }, null, 'work::/work/work-feature')
    expect(launch.env.GH_TOKEN).toBe('tok-work')
    expect(launch.env.GITHUB_TOKEN).toBeUndefined()
  })

  it("keeps gh's own login for another owner, a remote project, and an unknown workspace", async () => {
    for (const id of ['mine::/work/mine', 'remote::/srv/infra', 'nope::/x', 'folder:abc']) {
      expect(await forkWithGitHubAccountEnv({ ...ambient }, id), id).toEqual(ambient)
    }
  })

  it("puts a project's own GitHub account ahead of its owner's", async () => {
    const env = await forkWithGitHubAccountEnv({ ...ambient }, 'bound::/work/bound')
    expect(env?.GH_TOKEN).toBe('tok-project')
  })

  it('leaves the env as it was when the login has no token here', async () => {
    expect(await forkWithGitHubAccountEnv({ ...ambient }, 'stale::/work/stale')).toEqual(ambient)
  })

  it('matches a host/owner key and ignores the owner on another host', async () => {
    settings = { forkGitHubOwnerAccounts: { 'github.com/ACME-corp': 'work-login' } }
    expect((await forkWithGitHubAccountEnv({ ...none }, 'work::/w'))?.GH_TOKEN).toBe('tok-work')
    settings = { forkGitHubOwnerAccounts: { 'ghe.example.com/acme-corp': 'work-login' } }
    expect(await forkWithGitHubAccountEnv({ ...none }, 'work::/w')).toEqual({})
  })
})

describe('GitHub account per owner hooks (BAD-1963)', () => {
  const read = (path: string): string => readFileSync(join(__dirname, '../..', path), 'utf8')

  it('runs before every terminal spawn and chat launch, and is installed on both hosts', () => {
    for (const file of ['ipc/pty/ipc/spawn-preflight.ts', 'ipc/pty/runtime/spawn-preflight.ts']) {
      expect(read(file), file).toContain(
        'args.env = await forkWithGitHubAccountEnv(args.env, args.worktreeId)'
      )
    }
    expect(read('runtime/agent-session/launch/structured-agent-launch-composition.ts')).toContain(
      'await forkStructuredLaunchEnvs(resolved.env, sessionEnv, record.location.workspaceId)'
    )
    for (const file of ['fork/fork-ready-foundation-hooks.ts', 'fork/headless-host.ts']) {
      expect(read(file), file).toContain('installForkGitHubOwnerAccounts(store)')
    }
  })
})
