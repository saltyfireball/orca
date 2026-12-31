// BAD-1760: upstream's bots.github, bots.linear, bots.slack, bots.lark and bots.teams setup methods, which no orca
// command calls, wait for a person when the orca CLI calls them (an agent speaking the RPC by hand,
// on this host or over a device's pairing); the app's window, a paired window and a phone go at once,
// and the reads (state, users, members, people) go as before. Through the runtime socket with the
// owner's token, the RPC admission and the real upstream methods; the connector cloud (signed out)
// and the Lark host (off) are stand-ins that only record which method reached them.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { OrcaRuntimeRpcServer } from '../../runtime/rpc/server/runtime-rpc'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import { STATUS_METHODS } from '../../runtime/rpc/methods/host-management/status'
import { BOT_GITHUB_METHODS } from '../../runtime/rpc/methods/bots/connectors/bots-github'
import { BOT_LINEAR_METHODS } from '../../runtime/rpc/methods/bots/connectors/bots-linear'
import { BOT_SLACK_METHODS } from '../../runtime/rpc/methods/bots/connectors/bots-slack'
import { BOT_LARK_METHODS } from '../../runtime/rpc/methods/bots/connectors/bots-lark'
import { BOT_PLUGIN_METHODS } from '../../runtime/rpc/methods/bots/connectors/bots-plugin'
import { BOT_TEAMS_METHODS } from '../../runtime/rpc/methods/bots/connectors/bots-teams'
import { RuntimeClient } from '../../../cli/runtime/client'
import { setForkPairingPersonConfirm, type PairingPersonAsk } from './pairing-person-gate'
import {
  FORK_CONNECTOR_SETUP_HELD,
  FORK_CONNECTOR_SETUP_OPEN,
  type ForkSetupConnector
} from './connector-setup-person'

// Made-up secrets: neither may reach the question.
const GRANT = `xoxe-TEST_ONLY_made_up_grant_${'g'.repeat(12)}`
const SECRET = `TEST_ONLY_made_up_secret_${'s'.repeat(12)}`
const APP = 'cli_a0b1c2d3e4f5a6b7'
const COMPANY = '00000000-0000-4000-8000-000000000001'

type Call = [method: string, params: unknown]

const CONNECTORS: {
  connector: ForkSetupConnector
  methods: readonly { name: string }[]
  held: Call[]
  open: Call[]
  /** Calls upstream answers from this host's own setup trips, never from the connector cloud. */
  local?: readonly string[]
  /** One held call and the words its question must carry. */
  named: [method: string, detail: string]
}[] = [
  {
    connector: 'github',
    methods: BOT_GITHUB_METHODS,
    held: [
      ['bots.github.unlink', { userId: '4001' }],
      ['bots.github.setDefaultBot', { botId: 'bot-a', userId: '4001' }]
    ],
    open: [
      ['bots.github.state', undefined],
      ['bots.github.users', { query: '' }]
    ],
    named: ['bots.github.unlink', 'Unlink a GitHub user from Orca (GitHub user 4001).']
  },
  {
    connector: 'linear',
    methods: BOT_LINEAR_METHODS,
    held: [
      ['bots.linear.unlink', { workspaceId: 'ws-1' }],
      ['bots.linear.setDefaultBot', { workspaceId: 'ws-1', botId: null }]
    ],
    open: [
      ['bots.linear.state', undefined],
      ['bots.linear.members', { workspaceId: 'ws-1', query: '' }]
    ],
    named: [
      'bots.linear.setDefaultBot',
      'Set the default Orca bot for a Linear workspace (no Orca bot, Linear workspace ws-1).'
    ]
  },
  {
    connector: 'slack',
    methods: BOT_SLACK_METHODS,
    held: [
      ['bots.slack.saveGrant', { refreshToken: GRANT }],
      ['bots.slack.forgetGrant', { teamId: 'T1' }],
      ['bots.slack.setUpApp', { botId: 'bot-a', teamId: 'T1' }],
      [
        'bots.slack.setUpAppForAccount',
        { botId: 'bot-a', teamId: 'T1', expectedAccountId: 'acct' }
      ],
      ['bots.slack.handOff', { botId: 'bot-a', teamId: 'T1' }],
      ['bots.slack.adoptApp', { botId: 'bot-a', teamId: 'T1' }],
      ['bots.slack.remove', { botId: 'bot-a', teamId: 'T1' }],
      ['bots.slack.setPostAs', { botId: 'bot-a', teamId: 'T1', postAs: 'computer' }]
    ],
    open: [
      ['bots.slack.state', { botId: 'bot-a' }],
      ['bots.slack.members', { botId: 'bot-a', query: '' }]
    ],
    named: [
      'bots.slack.setPostAs',
      "Change who a bot's Slack replies post as (Orca bot bot-a, Slack workspace T1, post as computer)."
    ]
  },
  {
    connector: 'lark',
    methods: BOT_LARK_METHODS,
    held: [
      ['bots.lark.startQr', { botId: 'bot-a', region: 'lark' }],
      ['bots.lark.pollQr', { sessionId: 'qr-1' }],
      ['bots.lark.cancelQr', { sessionId: 'qr-1' }],
      [
        'bots.lark.connectManual',
        { botId: 'bot-a', region: 'lark', appId: APP, appSecret: SECRET, replaceAppId: APP }
      ],
      ['bots.lark.completePairing', { appId: APP }],
      ['bots.lark.checkApproval', { appId: APP }],
      ['bots.lark.disconnect', { botId: 'bot-a', appId: APP }],
      ['bots.lark.exportDiagnostics', { appId: APP }]
    ],
    open: [
      ['bots.lark.state', undefined],
      ['bots.lark.people', { appId: APP, query: '' }],
      ['bots.lark.hearsApps', { appId: APP }]
    ],
    named: [
      'bots.lark.connectManual',
      `Connect a Lark app to an Orca bot with a pasted app secret (Orca bot bot-a, Lark app ${APP}, replacing the secret of Lark app ${APP}).`
    ]
  },
  {
    connector: 'teams',
    methods: BOT_TEAMS_METHODS,
    held: [
      ['bots.teams.setUp', { botId: 'bot-a' }],
      ['bots.teams.redeem', { botId: 'bot-a', result: 's'.repeat(43) }],
      ['bots.teams.cancel', { botId: 'bot-a' }],
      ['bots.teams.linkMe', { pressed: SECRET }],
      ['bots.teams.disconnect', { botId: 'bot-a', companyId: COMPANY }]
    ],
    open: [
      ['bots.teams.offered', undefined],
      ['bots.teams.state', { botId: 'bot-a' }],
      ['bots.teams.wait', { botId: 'bot-a', tripId: '7d3f6f5e-9a51-4a53-9b51-0f7f3a0c9e11' }],
      ['bots.teams.file', { botId: 'bot-a', companyId: COMPANY }],
      ['bots.teams.name', { botId: 'bot-a', companyId: COMPANY }],
      ['bots.teams.people', { botId: 'bot-a', companyId: COMPANY, query: '' }]
    ],
    local: ['bots.teams.cancel', 'bots.teams.redeem', 'bots.teams.wait'],
    named: [
      'bots.teams.disconnect',
      `Disconnect an Orca bot from a Microsoft Teams company (Orca bot bot-a, Teams company ${COMPANY}).`
    ]
  },
  {
    connector: 'plugin',
    methods: BOT_PLUGIN_METHODS,
    held: [
      [
        'bots.plugin.connect',
        { botId: 'bot-a', pluginKey: 'acme.chat', app: 'chat', login: { token: SECRET } }
      ],
      ['bots.plugin.signIn', { botId: 'bot-a', signIn: 'sign-1' }],
      ['bots.plugin.stopSignIn', { botId: 'bot-a', signIn: 'sign-1' }],
      ['bots.plugin.retry', { botId: 'bot-a', accountId: 'acct-1' }],
      ['bots.plugin.disconnect', { botId: 'bot-a', accountId: 'acct-1' }]
    ],
    open: [
      ['bots.plugin.state', undefined],
      ['bots.plugin.claimState', { botId: 'bot-a', accountId: 'acct-1' }],
      ['bots.plugin.people', { botId: 'bot-a', accountId: 'acct-1', query: '' }]
    ],
    named: [
      'bots.plugin.connect',
      "Connect a plugin's chat app to an Orca bot with a pasted login (Orca bot bot-a, plugin acme.chat)."
    ]
  }
]

const ALL_METHODS = [
  ...BOT_GITHUB_METHODS,
  ...BOT_LINEAR_METHODS,
  ...BOT_SLACK_METHODS,
  ...BOT_LARK_METHODS,
  ...BOT_TEAMS_METHODS,
  ...BOT_PLUGIN_METHODS
]

let rpcDir: string
let runtime: OrcaRuntimeService
let server: OrcaRuntimeRpcServer
let calling = ''
let reached: Set<string>

beforeEach(async () => {
  rpcDir = mkdtempSync(join(tmpdir(), 'orca-connector-setup-person-'))
  runtime = new OrcaRuntimeService()
  reached = new Set()
  vi.spyOn(runtime.parts.bots.records, 'assertEnabled').mockImplementation(() => {})
  // Signed out on this test runtime: a method that reaches the connector cloud is recorded.
  vi.spyOn(runtime.parts.bots, 'getConnectorCloud').mockImplementation(() => {
    reached.add(calling)
    return null
  })
  // No Lark host: a method that reaches it is recorded, then told Lark is off.
  runtime.parts.bots.larkHostLifecycle = {
    ensureStarted: async () => {
      reached.add(calling)
      return { status: 'off' } as const
    },
    startIfConfigured: async () => null,
    recoverWith: async () => ({ status: 'off' }) as const,
    credentialFilePath: () => ''
  }
  // No plugin chat app host either.
  runtime.parts.bots.chatAppHostLifecycle = {
    ...runtime.parts.bots.larkHostLifecycle,
    signIns: { stop: () => reached.add(calling) },
    ensureStarted: async () => {
      reached.add(calling)
      return { status: 'off' } as const
    }
  } as never
  server = new OrcaRuntimeRpcServer({
    runtime,
    methods: [...STATUS_METHODS, ...ALL_METHODS],
    userDataPath: rpcDir,
    enableWebSocket: true,
    wsPort: 0
  })
  await server.start()
})

afterEach(async () => {
  setForkPairingPersonConfirm(null)
  vi.restoreAllMocks()
  await server.stop()
  rmSync(rpcDir, { recursive: true, force: true })
})

const cliCall = (method: string, params: unknown) => {
  calling = method
  return new RuntimeClient(rpcDir, 10_000, null, null).call(method, params)
}

const dispatch = (
  method: string,
  params: unknown,
  options: Parameters<RpcDispatcher['dispatch']>[1]
) => {
  calling = method
  return new RpcDispatcher({ runtime, methods: ALL_METHODS }).dispatch(
    { id: '1', authToken: 'owner', method, params },
    options
  )
}

describe.each(CONNECTORS)(
  "an agent's bots.$connector setup call needs a person (BAD-1760)",
  ({ connector, methods, held, open, named, local = [] }) => {
    const heldNames = held.map(([name]) => name)
    const reaching = (names: readonly string[]) =>
      names.filter((name) => !local.includes(name)).sort()

    it('classifies every method upstream defines as held or open', () => {
      expect(methods.map((m) => m.name).sort()).toEqual(
        [
          ...Object.keys(FORK_CONNECTOR_SETUP_HELD[connector]),
          ...FORK_CONNECTOR_SETUP_OPEN[connector]
        ].sort()
      )
      expect([...heldNames].sort()).toEqual(
        Object.keys(FORK_CONNECTOR_SETUP_HELD[connector]).sort()
      )
      expect(open.map(([name]) => name).sort()).toEqual(
        [...FORK_CONNECTOR_SETUP_OPEN[connector]].sort()
      )
    })

    it('refuses a held call from the orca CLI on a host with no window, and lets a read go', async () => {
      const rpc = `bots\\.${connector}`
      for (const [method, params] of held) {
        await expect(cliCall(method, params), method).rejects.toThrow(
          new RegExp(
            `a bot's GitHub, Linear, Slack, Lark or Teams connection .* needs a person, and the orca CLI on this host, calling the ${rpc} RPC directly asked\\. This host has no Orca window`
          )
        )
      }
      expect([...reached]).toEqual([])
      for (const [method, params] of open) {
        await expect(cliCall(method, params), method).resolves.toBeDefined()
      }
      expect([...reached].sort()).toEqual(reaching(open.map(([name]) => name)))
    })

    it('asks in the app per held method, names what it touches and no secret, and goes only after Allow', async () => {
      const asks: PairingPersonAsk[] = []
      let allow = false
      setForkPairingPersonConfirm(async (ask) => {
        asks.push(ask)
        return allow
      })
      for (const [method, params] of held) {
        await expect(cliCall(method, params), method).rejects.toThrow(/needs a person/)
      }
      expect([...reached]).toEqual([])
      expect(asks).toHaveLength(held.length)
      expect(asks.every((ask) => ask.action === 'connector-setup')).toBe(true)
      expect(asks.map((ask) => ask.detail)).toContain(named[1])
      expect(JSON.stringify(asks)).not.toContain('TEST_ONLY_made_up')
      allow = true
      for (const [method, params] of held) {
        // Allowed, the call reaches upstream's handler, which says this host is signed out or Lark is off.
        await expect(cliCall(method, params), method).resolves.toMatchObject({
          result: { ok: ['bots.teams.cancel', 'bots.plugin.stopSignIn'].includes(method) }
        })
      }
      expect([...reached].sort()).toEqual(reaching(heldNames))
      // The reads never ask.
      for (const [method, params] of open) {
        await cliCall(method, params)
      }
      expect(asks).toHaveLength(2 * held.length)
    })

    it("refuses a paired computer's orca CLI", async () => {
      for (const [method, params] of held) {
        const response = await dispatch(method, params, {
          caller: { kind: 'paired-device', deviceId: 'device-1', agent: true }
        })
        expect(response.ok, method).toBe(false)
        expect(JSON.stringify(response), method).toMatch(/the orca CLI on a paired computer/)
      }
      expect([...reached]).toEqual([])
    })

    it('lets the Orca window, a paired window and a phone go at once', async () => {
      const confirm = vi.fn(async () => false)
      setForkPairingPersonConfirm(confirm)
      for (const options of [
        { caller: { kind: 'desktop' } },
        { caller: { kind: 'paired-device', deviceId: 'window-1' }, clientKind: 'runtime' },
        { caller: { kind: 'paired-device', deviceId: 'phone-1' }, clientKind: 'mobile' }
      ] as const) {
        reached.clear()
        for (const [method, params] of [...held, ...open]) {
          const response = await dispatch(method, params, options)
          expect(response.ok, `${method} ${options.caller.kind}`).toBe(true)
        }
        expect([...reached].sort(), options.caller.kind).toEqual(
          reaching([...heldNames, ...open.map(([name]) => name)])
        )
      }
      expect(confirm).not.toHaveBeenCalled()
    })
  }
)
