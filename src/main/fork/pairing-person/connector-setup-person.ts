// BAD-1760 (FORK.md "Owner-only actions"): upstream's bots.github, bots.linear, bots.slack,
// bots.lark and bots.teams setup methods link and unlink a person's GitHub or Linear identity, set the default bot
// that answers for them, save or forget a Slack grant, set up, hand off, adopt or remove a bot's Slack
// app, change who its Slack replies post as, and bind, re-key or drop a Lark app on a bot. No orca
// command calls them (the app's Connectors setup does, over IPC or a paired window's pairing), so the
// orca CLI calling one is an agent speaking the RPC by hand: it waits for a person in the app, and a
// host with no window refuses. As for bots.telegram (BAD-1734) and bots.discord (BAD-1742).
// The reads stay open: state, and the users, members and people lookups the setup screens search.
// The question names the connector, bot, user, workspace or app; never a grant or a pasted secret.
import { forkRefuseTeammateSetup } from '../teammate-chat-app-setup/teammate-chat-app-setup'
import { forkHoldByHandMethods, type ByHandHold } from './rpc-by-hand-person'

// BAD-1827: `links` is upstream's generic bots.links.unlink beside the GitHub and Linear unlinks.
// v1.4.328: `plugin` is upstream's chat apps that plugins bring, behind its hidden switch.
export type ForkSetupConnector =
  | 'github'
  | 'linear'
  | 'slack'
  | 'lark'
  | 'teams'
  | 'links'
  | 'plugin'

const CONNECTOR_NAME: Record<ForkSetupConnector, string> = {
  github: 'GitHub',
  linear: 'Linear',
  slack: 'Slack',
  lark: 'Lark',
  teams: 'Teams',
  links: 'linked',
  plugin: 'chat app'
}

/** bots.links names its connector in the params' `source`. */
const LINK_SOURCE_NAME: Readonly<Record<string, string>> = {
  slack: 'Slack',
  github: 'GitHub',
  linear: 'Linear'
}

/** What each held method does, in the question. Together with the open list below it must name
 *  every method upstream defines, so a new upstream method is classified before it ships. */
export const FORK_CONNECTOR_SETUP_HELD: Readonly<
  Record<ForkSetupConnector, Readonly<Record<string, string>>>
> = {
  github: {
    'bots.github.unlink': 'Unlink a GitHub user from Orca',
    'bots.github.setDefaultBot': 'Set the default Orca bot for a GitHub user'
  },
  linear: {
    'bots.linear.unlink': 'Unlink a Linear workspace from Orca',
    'bots.linear.setDefaultBot': 'Set the default Orca bot for a Linear workspace'
  },
  slack: {
    'bots.slack.saveGrant': "Save a Slack grant for this host's Orca account",
    'bots.slack.forgetGrant': 'Forget the Slack grant of a Slack workspace',
    'bots.slack.setUpApp': "Set up a bot's Slack app",
    'bots.slack.setUpAppForAccount': "Set up a bot's Slack app for an Orca account",
    'bots.slack.handOff': "Hand off a bot's Slack app to another Orca account",
    'bots.slack.adoptApp': "Adopt a bot's Slack app after a hand-off",
    'bots.slack.remove': "Remove a bot's Slack app",
    'bots.slack.setPostAs': "Change who a bot's Slack replies post as"
  },
  lark: {
    'bots.lark.startQr': 'Start connecting a Lark app to an Orca bot by QR code',
    'bots.lark.pollQr': 'Finish a Lark QR connection (connects the app)',
    'bots.lark.cancelQr': 'Cancel a Lark QR connection',
    'bots.lark.connectManual': 'Connect a Lark app to an Orca bot with a pasted app secret',
    'bots.lark.completePairing': "Complete a Lark app's pairing",
    'bots.lark.checkApproval': "Check a Lark app's approval and save what it reads",
    'bots.lark.disconnect': 'Disconnect a Lark app from an Orca bot',
    'bots.lark.exportDiagnostics': "Export a Lark app's diagnostics"
  },
  teams: {
    'bots.teams.setUp': "Set up a bot's Microsoft Teams app",
    'bots.teams.redeem': "Finish a bot's Microsoft Teams setup",
    'bots.teams.cancel': "Cancel a bot's Microsoft Teams setup",
    'bots.teams.linkMe': "Link a Microsoft Teams person to this host's Orca account",
    'bots.teams.disconnect': 'Disconnect an Orca bot from a Microsoft Teams company'
  },
  links: {
    'bots.links.unlink': "Unlink a person's linked account from this host's Orca account"
  },
  plugin: {
    'bots.plugin.connect': "Connect a plugin's chat app to an Orca bot with a pasted login",
    'bots.plugin.signIn': "Sign an Orca bot in to a plugin's chat app",
    'bots.plugin.stopSignIn': "Cancel an Orca bot's sign-in to a plugin's chat app",
    'bots.plugin.retry': "Reconnect an Orca bot's account in a plugin's chat app",
    'bots.plugin.disconnect': "Disconnect an Orca bot from a plugin's chat app"
  }
}

/** Reads the setup screens make, left as they are: no person is asked. */
export const FORK_CONNECTOR_SETUP_OPEN: Readonly<Record<ForkSetupConnector, readonly string[]>> = {
  github: ['bots.github.state', 'bots.github.users'],
  linear: ['bots.linear.state', 'bots.linear.members'],
  slack: ['bots.slack.state', 'bots.slack.members'],
  lark: ['bots.lark.state', 'bots.lark.people', 'bots.lark.hearsApps'],
  teams: [
    'bots.teams.offered',
    'bots.teams.state',
    'bots.teams.wait',
    'bots.teams.file',
    'bots.teams.name',
    'bots.teams.people'
  ],
  links: ['bots.links.list'],
  plugin: ['bots.plugin.state', 'bots.plugin.claimState', 'bots.plugin.people']
}

type SetupParams = {
  botId?: unknown
  userId?: unknown
  workspaceId?: unknown
  teamId?: unknown
  companyId?: unknown
  appId?: unknown
  pluginKey?: unknown
  accountId?: unknown
  replaceAppId?: unknown
  sessionId?: unknown
  expectedAccountId?: unknown
  postAs?: unknown
  source?: unknown
}

const field = (value: unknown): string | null =>
  typeof value === 'string' || typeof value === 'number' ? String(value).slice(0, 80) : null

function named(connector: ForkSetupConnector, params: unknown): string {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: each field is read as unknown.
  const p = (params ?? {}) as SetupParams
  const source = typeof p.source === 'string' ? LINK_SOURCE_NAME[p.source] : undefined
  const name = connector === 'links' ? (source ?? 'linked') : CONNECTOR_NAME[connector]
  const workspace = connector === 'slack' ? 'Slack workspace' : `${name} workspace`
  const parts = [
    p.botId === null ? 'no Orca bot' : field(p.botId) && `Orca bot ${field(p.botId)}`,
    field(p.userId) && `${name} user ${field(p.userId)}`,
    field(p.workspaceId) && `${workspace} ${field(p.workspaceId)}`,
    field(p.teamId) && `${workspace} ${field(p.teamId)}`,
    field(p.companyId) && `${name} company ${field(p.companyId)}`,
    field(p.appId) && `${name} app ${field(p.appId)}`,
    field(p.pluginKey) && `plugin ${field(p.pluginKey)}`,
    field(p.accountId) && `account ${field(p.accountId)}`,
    field(p.replaceAppId) && `replacing the secret of ${name} app ${field(p.replaceAppId)}`,
    field(p.sessionId) && `session ${field(p.sessionId)}`,
    field(p.expectedAccountId) && `Orca account ${field(p.expectedAccountId)}`,
    field(p.postAs) && `post as ${field(p.postAs)}`
  ].filter(Boolean)
  return parts.length > 0 ? ` (${parts.join(', ')})` : ''
}

function holdsOf(connector: ForkSetupConnector): Readonly<Record<string, ByHandHold>> {
  return Object.fromEntries(
    Object.entries(FORK_CONNECTOR_SETUP_HELD[connector]).map(([name, what]) => [
      name,
      {
        action: 'connector-setup',
        detail: (params: unknown) => `${what}${named(connector, params)}.`
      }
    ])
  )
}

/** Hook in bots-github.ts, bots-linear.ts, bots-slack.ts, bots-lark.ts, bots-teams.ts,
 *  bots-links.ts and bots-plugin.ts: each held method asks a person first when the orca CLI calls it; the reads go as they are. */
export function forkHoldConnectorSetupMethods<M extends readonly object[]>(
  connector: ForkSetupConnector,
  methods: M
): M[number][] {
  return forkRefuseTeammateSetup(
    forkHoldByHandMethods(methods, `bots.${connector}`, holdsOf(connector))
  )
}
