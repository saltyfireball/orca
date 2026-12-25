// BAD-1896 (FORK.md "Blackfish Cloud connector"): the remaining connector routes through the real
// desktop client, built as the app builds it with the provider set to Blackfish and a host key saved,
// against the real connector Worker in workerd and a local stand-in for GitHub, Linear and Slack:
// - Request access: a Linear mention from someone the bot does not take is listed by the host's own
//   listHostAccessRequests, opened from its owner link by redeemHostAccessRequest, and granted by
//   decideHostAccessRequest, which adds the person to the bot;
// - member lookups for Who can ask (the Settings client's linearMembers and githubUsers);
// - turn state: the app's turn events after a Slack mention reach the cloud and the thread shows
//   pickup and done;
// - the shared verbs (postConnectorAction) and a bot's own posts (postConnectorBotMessage);
// - cloud-hosted webhooks through the app's webhookCloudCalls, with a caller's call reaching the
//   app's trigger runner and its run granted once;
// - an item ask synced with the app's own contract schema (no desktop caller lists item.ask.card yet).
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { ConnectorCloud } from '../../connector-cloud/connector-cloud'
import { botsCloudClient } from '../../connector-cloud/bots-cloud-client'
import { postConnectorAction } from '../../connector-cloud/connector-actions'
import { postConnectorBotMessage } from '../../connector-cloud/connector-replies'
import { fakeMachine, fakeSeam } from '../../connector-cloud/fake-connector-seam.test-fixture'
import {
  decideHostAccessRequest,
  listHostAccessRequests,
  redeemHostAccessRequest,
  type BotAccessHostDeps
} from '../../bots/access/bot-access-host'
import { webhookCloudCalls } from '../../webhooks/webhook-cloud-routes'
import { CONNECTOR_PATHS } from '../../../shared/connectors/connector-cloud-paths'
import {
  ConnectorItemAskSyncResponse,
  type ConnectorItemAskSyncResponse as ItemAskSyncAnswer
} from '../../../shared/connector-item-ask-contract'
import type { Bot } from '../../../shared/bot-types'
import type {
  ConnectorBot,
  ConnectorDelivery,
  ConnectorTrigger
} from '../../../shared/connectors/connector-cloud-contract'
import { installForkStablyCloudSource } from '../stably-cloud/stably-cloud-source'
import { forkConnectorCloudAccess } from './blackfish-connector-access'
import {
  postLinear,
  postSlack,
  startConnectorWorker,
  type LocalWorker
} from '../../../../cloud/apps/blackfish-connector/test/worker-harness'
import {
  startFakeSources,
  type FakeSources
} from '../../../../cloud/apps/blackfish-connector/test/fake-sources'

const LINEAR_SECRET = 'linear-webhook-secret-for-routes-wiring'
const SLACK_SECRET = 'slack-signing-secret-for-routes-wiring'
const NOT_CONFIGURED = { configured: false } as const

let worker: LocalWorker
let sources: FakeSources
const clouds: ConnectorCloud[] = []
const profiles: string[] = []

beforeAll(async () => {
  sources = await startFakeSources()
  worker = await startConnectorWorker({ ...sources.vars, SLACK_SIGNING_SECRET: SLACK_SECRET })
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

async function until(done: () => boolean | Promise<boolean>, ms = 20_000): Promise<void> {
  const end = Date.now() + ms
  while (!(await done()) && Date.now() < end) {
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}

/** An account and a host key, made by the operator. */
async function keyFor(accountId: string): Promise<string> {
  expect((await worker.admin('POST', '/admin/accounts', { id: accountId })).status).toBe(200)
  const made = await worker.admin('POST', '/admin/hosts', { accountId, name: 'desk' })
  return (made.json as { key: string }).key
}

/** The app's connector with provider Blackfish and this key, connected (its hello answered). */
async function desktop(
  key: string,
  bots: ConnectorBot[] = [],
  triggers: ConnectorTrigger[] = [],
  ran: ConnectorDelivery[] = []
) {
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
  const profile = mkdtempSync(join(tmpdir(), 'blackfish-connector-routes-'))
  profiles.push(profile)
  const seam = fakeSeam()
  const machine = fakeMachine(() => seam)
  machine.botList = bots
  machine.triggers = () => triggers
  machine.runTrigger = async (delivery) => {
    ran.push(delivery)
    return true
  }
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
  return { cloud, seam, machine, client: botsCloudClient(cloud) }
}

function connectorBot(rows: ConnectorBot['sharedAppWorkspaces']): ConnectorBot {
  return {
    id: 'bot-1',
    name: 'Reviewer',
    agent: 'claude',
    members: [],
    paused: false,
    handle: 'reviewer',
    sharedAppWorkspaces: rows
  }
}

describe('Request access', () => {
  it('lists, opens and grants a Linear ask, adding the person to the bot on this host', async () => {
    const key = await keyFor('acct_access_wiring')
    expect(
      (
        await worker.admin('POST', '/admin/installations', {
          source: 'linear',
          workspaceId: 'org-wiring-1',
          accountId: 'acct_access_wiring',
          ownerUserId: 'lin-owner',
          webhookSecret: LINEAR_SECRET,
          mentionNames: ['sample-bot']
        })
      ).status
    ).toBe(200)
    expect(
      (
        await worker.admin('PUT', '/admin/post-tokens', {
          source: 'linear',
          workspaceId: 'org-wiring-1',
          token: 'lin_app_wiring_token_0001'
        })
      ).status
    ).toBe(204)
    const { cloud } = await desktop(key, [
      connectorBot([{ source: 'linear', workspaceId: 'org-wiring-1', members: [] }])
    ])
    let bot = {
      id: 'bot-1',
      members: [],
      linear: { workspaceId: 'org-wiring-1', workspaceName: 'Sample Org' },
      slack: null
    } as unknown as Bot
    const deps: BotAccessHostDeps = {
      bots: () => [bot],
      cloud: () => cloud,
      updateBot: async (_botId, edit) => {
        bot = { ...bot, ...edit(bot) } as Bot
        return bot
      }
    }
    expect(await listHostAccessRequests(deps)).toEqual({ ok: true, value: [] })

    const comment = {
      action: 'create',
      type: 'Comment',
      organizationId: 'org-wiring-1',
      actor: { id: 'lin-asker', name: 'Robin', email: 'robin@example.test', type: 'user' },
      data: {
        id: 'c-9',
        body: '@sample-bot reviewer please look',
        issueId: 'issue-w1',
        issue: { id: 'issue-w1', identifier: 'SMP-3', team: { id: 't', key: 'SMP', name: 'S' } }
      }
    }
    expect(
      (await postLinear(worker.origin, LINEAR_SECRET, comment, 'wiring-access-1')).status
    ).toBe(200)
    const listed = await listHostAccessRequests(deps)
    expect(listed.ok && listed.value).toEqual([
      expect.objectContaining({
        botId: 'bot-1',
        source: 'linear',
        workspaceId: 'org-wiring-1',
        requester: expect.objectContaining({
          id: 'lin-asker',
          name: 'Robin',
          detail: 'robin@example.test'
        })
      })
    ])
    const token = /access-request\?t=([A-Za-z0-9_-]{43})/.exec(sources.posted.at(-1)!.text)![1]!
    const opened = await redeemHostAccessRequest(deps, { token })
    expect(opened).toMatchObject({ kind: 'redeemed', botId: 'bot-1' })
    expect(await redeemHostAccessRequest(deps, { token })).toEqual({ kind: 'expired' })

    const requestId = listed.ok ? listed.value[0]!.requestId : ''
    expect(await decideHostAccessRequest(deps, { requestId, decision: 'granted' }, null)).toEqual({
      ok: true,
      value: undefined
    })
    expect(bot.members).toEqual([
      expect.objectContaining({ id: 'lin-asker', source: 'linear', workspaceId: 'org-wiring-1' })
    ])
    expect(await listHostAccessRequests(deps)).toEqual({ ok: true, value: [] })
  })
})

describe('member lookups', () => {
  it('finds Linear members by name and a GitHub user by login for Who can ask', async () => {
    const key = await keyFor('acct_members_wiring')
    expect(
      (
        await worker.admin('POST', '/admin/installations', {
          source: 'linear',
          workspaceId: 'org-members-w',
          accountId: 'acct_members_wiring',
          ownerUserId: 'lin-o'
        })
      ).status
    ).toBe(200)
    expect(
      (
        await worker.admin('PUT', '/admin/post-tokens', {
          source: 'linear',
          workspaceId: 'org-members-w',
          token: 'lin_app_members_wiring_01'
        })
      ).status
    ).toBe(204)
    sources.linearUsers = [
      { id: 'lu-9', name: 'Casey Sample', displayName: 'casey', active: true, guest: false }
    ]
    sources.githubUsers['casey-sample'] = { id: 9900303, login: 'casey-sample', type: 'User' }
    const { client } = await desktop(key)
    expect(await client.linearMembers('org-members-w', 'case')).toEqual({
      ok: true,
      value: { members: [{ id: 'lu-9', name: 'Casey Sample', handle: 'casey' }], complete: true }
    })
    expect(await client.githubUsers('casey-sample')).toEqual({
      ok: true,
      value: { members: [{ id: '9900303', name: 'casey-sample' }], complete: true }
    })
  })
})

async function slackOwner(accountId: string, teamId: string): Promise<void> {
  expect(
    (
      await worker.admin('POST', '/admin/installations', {
        source: 'slack',
        workspaceId: teamId,
        accountId,
        ownerUserId: 'UOWNER'
      })
    ).status
  ).toBe(200)
  expect(
    (
      await worker.admin('PUT', '/admin/post-tokens', {
        source: 'slack',
        workspaceId: teamId,
        token: `xoxb-wiring-token-${teamId}`
      })
    ).status
  ).toBe(204)
}

function slackMention(teamId: string, eventId: string, text: string, ts: string) {
  return {
    type: 'event_callback',
    team_id: teamId,
    event_id: eventId,
    authorizations: [{ user_id: 'UAPPBOT' }],
    event: {
      type: 'app_mention',
      user: 'UOWNER',
      text,
      channel: 'CROOM',
      ts,
      channel_type: 'channel'
    }
  }
}

describe('turn state, actions and bot posts', () => {
  it("shows the app's turn in the Slack thread, and acts and posts as the bot", async () => {
    const key = await keyFor('acct_turns_wiring')
    await slackOwner('acct_turns_wiring', 'TWIRE1')
    const { cloud, seam } = await desktop(key, [
      connectorBot([{ source: 'slack', workspaceId: 'TWIRE1', members: [] }])
    ])
    expect(cloud.cloudFeatures()?.has('actions')).toBe(true)
    expect(
      (
        await postSlack(
          worker.origin,
          SLACK_SECRET,
          slackMention('TWIRE1', 'EvW1', '<@UAPPBOT> summarize', '1700000400.000100')
        )
      ).status
    ).toBe(200)
    await until(() => seam.calls.start.mock.calls.length > 0)
    const conversation = seam.calls.start.mock.calls[0]![1] as {
      source: 'slack'
      externalId: string
    }
    expect(conversation.source).toBe('slack')
    const at = Date.now()
    seam.emit({
      kind: 'linked',
      conversation,
      worktreeId: 'wt',
      paneKey: 'tab:1',
      agent: 'claude'
    } as never)
    seam.emit({
      kind: 'turn-started',
      conversation,
      worktreeId: 'wt',
      paneKey: 'tab:1',
      at
    } as never)
    const reactions = () =>
      sources.reactions.filter((entry) => entry.where === 'CROOM:1700000400.000100')
    await until(() => reactions().length > 0)
    expect(reactions()).toEqual([
      { source: 'slack', where: 'CROOM:1700000400.000100', name: 'eyes' }
    ])
    seam.emit({
      kind: 'turn-ended',
      conversation,
      worktreeId: 'wt',
      paneKey: 'tab:1',
      turnId: at,
      stopReason: 'success',
      at: at + 10,
      origin: 'delivery'
    } as never)
    await until(() => reactions().length >= 3)
    expect(reactions().map((entry) => `${entry.removed ? '-' : '+'}${entry.name}`)).toEqual([
      '+eyes',
      '-eyes',
      '+white_check_mark'
    ])

    const signal = new AbortController().signal
    const posted = await postConnectorAction(
      cloud,
      {
        botId: 'bot-1',
        verb: 'post',
        ref: 'slack:TWIRE1:CNEWS',
        args: { text: 'Release is out.', postId: 'w-post-1' }
      },
      signal
    )
    expect(posted).toMatchObject({
      ok: true,
      value: {
        ok: true,
        result: { target: { ref: expect.stringMatching(/^slack:TWIRE1:CNEWS::/) } }
      }
    })
    expect(sources.posted.filter((entry) => entry.text === 'Release is out.')).toHaveLength(1)
    const capabilities = await postConnectorAction(
      cloud,
      { botId: 'bot-1', verb: 'capabilities', args: {} },
      signal
    )
    expect(capabilities).toMatchObject({
      ok: true,
      value: { ok: true, result: { sources: [expect.objectContaining({ source: 'slack' })] } }
    })

    expect(
      await postConnectorBotMessage(
        cloud,
        'bot-1',
        { postId: 'w-post-2', channelId: 'CANNOUNCE', text: 'Nightly is green.' },
        signal
      )
    ).toMatchObject({ ok: true })
    expect(sources.posted.at(-1)).toMatchObject({
      source: 'slack',
      where: 'CANNOUNCE:',
      text: 'Nightly is green.'
    })
    expect(
      await postConnectorBotMessage(
        cloud,
        'bot-1',
        { postId: 'w-post-3', ref: 'slack:TWIRE1:CNEWS', text: 'By ref.' },
        signal
      )
    ).toMatchObject({ ok: true })
    expect(sources.posted.at(-1)).toMatchObject({ where: 'CNEWS:', text: 'By ref.' })

    // An item ask on the bot's thread, in the app's own contract shape.
    const synced = await cloud.call(
      CONNECTOR_PATHS.itemAsks,
      {
        v: 1,
        botId: 'bot-1',
        itemUid: 'item-wiring-1',
        cycle: 1,
        revision: 1,
        conversation,
        state: 'open',
        askEventId: 1,
        itemNumber: 4,
        title: 'Choose a name',
        content: { mode: 'prose', text: 'What should the release be called?' }
      },
      ConnectorItemAskSyncResponse
    )
    expect(synced.ok && (synced.value as ItemAskSyncAnswer)).toMatchObject({
      status: 'posted',
      cycle: 1,
      revision: 1
    })
    expect(sources.posted.at(-1)).toMatchObject({
      where: 'CROOM:1700000400.000100',
      text: expect.stringContaining('Item #4: Choose a name')
    })
  })
})

describe('cloud-hosted webhooks', () => {
  it("mints a hook, and a caller's call reaches the app's trigger runner and starts its run once", async () => {
    const key = await keyFor('acct_hooks_wiring')
    const ran: ConnectorDelivery[] = []
    const triggers: ConnectorTrigger[] = []
    const { cloud, machine } = await desktop(key, [connectorBot([])], triggers, ran)
    expect(cloud.cloudFeatures()?.has('webhooks')).toBe(true)
    const calls = webhookCloudCalls(() => cloud)
    const minted = await calls.mint({
      operationId: 'wiring-mint-1',
      automationId: 'auto-w',
      botId: 'bot-1'
    })
    expect(minted?.ok).toBe(true)
    const hook = minted?.ok ? minted.value : null
    expect(hook?.url).toBe(`${worker.origin}/hooks/${hook?.hookId}`)
    triggers.push({
      id: `wh-${hook!.hookId}`,
      automationId: 'auto-w',
      botId: 'bot-1',
      source: 'webhook',
      event: 'call',
      rev: 1,
      graceMinutes: 60
    } as ConnectorTrigger)
    machine.inputsChanged()
    await until(async () => {
      const read = await calls.get(hook!.hookId)
      return read?.ok === true && read.value.state === 'live'
    })
    const revealed = await calls.reveal(hook!.hookId, {})
    const hookKey = revealed?.ok ? revealed.value.key : ''
    const response = await fetch(`${hook!.url}/${hookKey}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ event: 'deploy.finished' })
    })
    const receipt = (await response.json()) as { callId: string; status: string }
    expect(receipt.status).toBe('queued')
    await until(() => ran.length > 0)
    expect(ran[0]).toMatchObject({
      kind: 'trigger',
      triggerId: `wh-${hook!.hookId}`,
      event: { key: receipt.callId, webhook: { callId: receipt.callId } }
    })
    const envelope = await calls.envelope(receipt.callId)
    expect(envelope?.ok && envelope.value.body).toEqual({
      kind: 'json',
      value: { event: 'deploy.finished' }
    })
    expect(await calls.start(receipt.callId, 'run-w1')).toEqual({
      ok: true,
      value: { started: true, runId: 'run-w1' }
    })
    const history = await calls.calls(hook!.hookId)
    expect(history?.ok && history.value.calls[0]).toMatchObject({
      kind: 'call',
      callId: receipt.callId,
      state: 'started',
      runId: 'run-w1'
    })
  })
})
