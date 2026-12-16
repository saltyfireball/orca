// BAD-1893 (FORK.md "Blackfish Cloud connector"): the rest of the connector through the real desktop
// client, built as the app builds it with the provider set to Blackfish and a host key saved, against
// the real connector Worker in workerd and a local stand-in for GitHub, Linear and Slack:
// - connect trips with the app's own one-trip code (loopback listener, redeem, Linear's sealed login
//   opened with this computer's key), for GitHub (adding access through the install page), Linear
//   and Slack, and the links, state and default-bot reads and writes the Settings cards make;
// - a person's bot conversation: a GitHub mention starts the bot's chat here, the app's reply goes
//   back through /replies as a comment on the issue, and a follow-up comment is a send;
// - a bot shared with a teammate: the teammate's Orca lists it and accepts it.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { ConnectorCloud } from '../../connector-cloud/connector-cloud'
import { botsCloudClient } from '../../connector-cloud/bots-cloud-client'
import { connectConnector } from '../../connector-cloud/connector-connect'
import { postConnectorOutboxReply } from '../../connector-cloud/connector-replies'
import { fakeMachine, fakeSeam } from '../../connector-cloud/fake-connector-seam.test-fixture'
import { sharedBotsCloud } from '../../bots/shared-with-me/shared-bots-cloud'
import type { ConnectorBot } from '../../../shared/connectors/connector-cloud-contract'
import type { ConnectLogin } from '../../../../cloud/packages/connector-contract/src/connect-login-seal'
import { installForkStablyCloudSource } from '../stably-cloud/stably-cloud-source'
import { forkConnectorCloudAccess } from './blackfish-connector-access'
import {
  FIXTURE,
  githubInstallationCreated,
  githubIssueComment,
  postGitHub,
  startConnectorWorker,
  type LocalWorker
} from '../../../../cloud/apps/blackfish-connector/test/worker-harness'
import {
  browse,
  startFakeSources,
  type FakeSources
} from '../../../../cloud/apps/blackfish-connector/test/fake-sources'

const GITHUB_SECRET = 'github-webhook-secret-for-finish-wiring'
const NOT_CONFIGURED = { configured: false } as const

let worker: LocalWorker
let sources: FakeSources
const clouds: ConnectorCloud[] = []
const profiles: string[] = []

beforeAll(async () => {
  sources = await startFakeSources()
  worker = await startConnectorWorker({
    ...sources.vars,
    GITHUB_WEBHOOK_SECRET: GITHUB_SECRET,
    GITHUB_APP_SLUG: 'sample-app'
  })
  sources.setWorkerOrigin(worker.origin)
}, 120_000)

afterAll(async () => {
  await worker?.stop()
  await sources?.stop()
})

afterEach(() => {
  for (const cloud of clouds.splice(0)) {
    cloud.signOutStarted()
  }
  installForkStablyCloudSource(() => undefined)
  for (const profile of profiles.splice(0)) {
    rmSync(profile, { recursive: true, force: true })
  }
})

async function until(done: () => boolean, ms = 20_000): Promise<void> {
  const end = Date.now() + ms
  while (!done() && Date.now() < end) {
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}

/** An account and a host key, made by the operator. */
async function keyFor(accountId: string, githubUserId?: string): Promise<string> {
  expect(
    (
      await worker.admin('POST', '/admin/accounts', {
        id: accountId,
        ...(githubUserId ? { githubUserId } : {})
      })
    ).status
  ).toBe(200)
  const made = await worker.admin('POST', '/admin/hosts', { accountId, name: 'desk' })
  return (made.json as { key: string }).key
}

/** The app's connector with provider Blackfish and this key, connected (its hello answered). */
async function desktop(key: string, bots: ConnectorBot[] = []) {
  // Every client in a test reads the same settings: one key per test that builds two clouds is
  // fixed below by building each client while its key is the saved one.
  installForkStablyCloudSource(() => ({
    forkCloudProvider: 'blackfish',
    forkCloudDomain: 'blackfish.example',
    forkBlackfishConnectorHostKey: key
  }))
  const access = forkConnectorCloudAccess(
    NOT_CONFIGURED as never,
    '/unused',
    { ORCA_CONNECTOR_URL: worker.origin },
    false
  )
  expect(access?.origin).toBe(worker.origin)
  const profile = mkdtempSync(join(tmpdir(), 'blackfish-connector-finish-'))
  profiles.push(profile)
  const seam = fakeSeam()
  const machine = fakeMachine(() => seam)
  machine.botList = bots
  const cloud = new ConnectorCloud({
    userDataPath: profile,
    machine,
    isFenced: () => false,
    fetchImpl: globalThis.fetch,
    ...access!
  })
  clouds.push(cloud)
  cloud.connect()
  await until(() => cloud.cloudFeatures() !== null && cloud.cloudFeatures() !== undefined)
  expect(cloud.cloudFeatures()).not.toBeNull()
  return { cloud, seam, client: botsCloudClient(cloud) }
}

// The system browser: follows the trip's redirects to the app's own loopback listener.
const openInBrowser = async (url: string): Promise<void> => {
  void browse(url, () => false)
}

describe('connect trips from Settings', () => {
  it('connects GitHub (adding access), Linear (keeping the sealed login) and Slack', async () => {
    const { client } = await desktop(await keyFor('acct_connect'))
    sources.installOn = { id: 4242999, login: 'sample-team-org' }

    const github = await connectConnector('github', client, {
      switchAccount: false,
      openExternal: openInBrowser,
      addAccess: { workspace: 'sample-team-org' }
    })
    expect(github).toEqual({
      ok: true,
      value: {
        identity: { userId: '9900101', name: 'Octo Owner', handle: 'octo-owner' },
        install: 'installed'
      }
    })
    const state = await client.githubState()
    expect(state.ok && state.value.installations).toContainEqual({
      installationId: '4242999',
      accountLogin: 'sample-team-org',
      repositories: null
    })
    expect(state.ok && state.value.account).toEqual({ userId: '9900101', login: 'octo-owner' })
    expect((await client.setGitHubDefaultBot('bot-1')).ok).toBe(true)
    const withDefault = await client.githubState()
    expect(withDefault.ok && withDefault.value.defaultBotId).toBe('bot-1')

    const kept: ConnectLogin[] = []
    const linear = await connectConnector('linear', client, {
      switchAccount: false,
      openExternal: openInBrowser,
      keepLogin: (login) => {
        kept.push(login)
      }
    })
    expect(linear).toMatchObject({
      ok: true,
      value: {
        identity: { userId: 'linear-user-1', handle: 'sam' },
        workspace: { id: 'org-fixture-1', urlKey: 'sample' },
        install: 'needs_admin'
      }
    })
    // The sealed login never reaches the renderer's answer; only this computer's key opened it.
    expect(linear.ok && 'sealedLogin' in (linear.value ?? {})).toBe(false)
    expect(kept).toHaveLength(1)
    expect(kept[0]).toMatchObject({
      refreshToken: 'lin_refresh_sample',
      clientId: 'linear-client-id'
    })
    const linearState = await client.linearState()
    expect(linearState.ok && linearState.value.workspaces.map((row) => row.workspaceId)).toEqual([
      'org-fixture-1'
    ])

    const slack = await connectConnector('slack', client, {
      switchAccount: true,
      openExternal: openInBrowser
    })
    expect(slack).toMatchObject({
      ok: true,
      value: { identity: { userId: 'UFIXTURE1' }, install: 'none' }
    })
    const links = await client.links.list()
    expect(
      links.ok && links.value.links.map((link) => `${link.source}:${link.userId}`).sort()
    ).toEqual(['github:9900101', 'linear:linear-user-1', 'slack:UFIXTURE1'])
    expect(
      (
        await client.links.unlink({
          source: 'slack',
          workspaceId: 'TFIXTURE1',
          userId: 'UFIXTURE1'
        })
      ).ok
    ).toBe(true)
    expect((await client.unlinkLinear('org-fixture-1')).ok).toBe(true)
    const after = await client.links.list()
    expect(after.ok && after.value.links.map((link) => link.source)).toEqual(['github'])
  }, 120_000)
})

describe('a person starts a bot conversation', () => {
  it('starts the bot chat from a GitHub mention, posts its reply on the issue and takes a follow-up', async () => {
    const key = await keyFor('acct_conversation', String(FIXTURE.installer.id))
    expect(
      (await postGitHub(worker.origin, GITHUB_SECRET, 'installation', githubInstallationCreated()))
        .status
    ).toBe(200)
    const bot: ConnectorBot = {
      id: 'bot-1',
      name: 'Reviewer',
      agent: 'claude',
      members: [],
      paused: false,
      handle: 'reviewer',
      sharedAppWorkspaces: [
        {
          source: 'github',
          workspaceId: String(FIXTURE.installationId),
          members: [String(FIXTURE.commenter.id)]
        }
      ]
    }
    const { cloud, seam } = await desktop(key, [bot])
    await postGitHub(
      worker.origin,
      GITHUB_SECRET,
      'issue_comment',
      githubIssueComment('@sample-app reviewer why does the build fail?')
    )
    await until(() => seam.calls.start.mock.calls.length > 0)
    const [, conversation, , input] = seam.calls.start.mock.calls[0] as unknown as [
      unknown,
      { source: string; externalId: string },
      string,
      { agent: string; target: unknown; prompt: string; asker: { role: string; userId: string } }
    ]
    expect(conversation).toEqual({
      source: 'github',
      externalId: `${FIXTURE.installationId}:${FIXTURE.repo.id}:17`
    })
    expect(input).toMatchObject({
      agent: 'claude',
      target: { kind: 'bot', botId: 'bot-1' },
      prompt: 'why does the build fail?',
      asker: { role: 'member', userId: String(FIXTURE.commenter.id) }
    })

    // The app's reply for the turn, as its outbox posts it to a cloud without replies.outbox.
    const posted = await postConnectorOutboxReply(cloud, {
      replyId: 'finish-reply-1',
      conversation: conversation as never,
      turnId: Date.now(),
      text: 'A test depends on the local timezone.'
    })
    expect(posted.ok).toBe(true)
    expect(sources.posted.filter((entry) => entry.source === 'github')).toContainEqual({
      source: 'github',
      where: `${FIXTURE.repo.full_name}#17`,
      text: 'A test depends on the local timezone.',
      auth: `Bearer ghs_installation_${FIXTURE.installationId}`
    })

    await postGitHub(
      worker.origin,
      GITHUB_SECRET,
      'issue_comment',
      githubIssueComment('Please pin it to UTC.')
    )
    await until(() => seam.calls.send.mock.calls.length > 0)
    expect(seam.calls.send.mock.calls[0]?.[1]).toEqual(conversation)
    expect(seam.calls.send.mock.calls[0]?.[3]).toMatchObject({ text: 'Please pin it to UTC.' })
  }, 120_000)
})

describe('a bot shared with a teammate', () => {
  it('is listed in the teammate Orca and its accept reaches the owner host', async () => {
    const ownerKey = await keyFor('acct_share_owner')
    const teammateKey = await keyFor('acct_share_teammate')
    const shared: ConnectorBot = {
      id: 'bot-share',
      name: 'Helper',
      agent: 'claude',
      members: [],
      paused: false,
      sharedWith: [{ shareId: 'share-wiring-1', accountId: 'acct_share_teammate' }],
      botPurpose: 'Answers questions about the docs'
    }
    await desktop(ownerKey, [shared])
    const { cloud: teammate } = await desktop(teammateKey)
    const shares = sharedBotsCloud(teammate)
    const mine = await shares.mine()
    expect(mine.ok && mine.value.shares).toEqual([
      expect.objectContaining({
        shareId: 'share-wiring-1',
        botId: 'bot-share',
        botName: 'Helper',
        state: 'needs-accept',
        botPurpose: 'Answers questions about the docs'
      })
    ])
    const devicePublicKey = Buffer.alloc(32, 4).toString('base64')
    const accepted = await shares.accept('share-wiring-1', {
      v: 1,
      devicePublicKey,
      sealKey: Buffer.alloc(32, 5).toString('base64')
    })
    expect(accepted).toMatchObject({ ok: true, value: { status: 'queued' } })
  }, 120_000)
})
