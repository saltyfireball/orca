// BAD-1374 (FORK.md "Pairing and device approval need a person"): what a pairing link or a device
// approval asked from an agent waits on. The CLI names the first agent marker its own environment
// carries; the host adds what it knows of the caller's terminal. Pure, shared by the CLI and main.
// BAD-1393 puts the owner's other controls behind the same question (FORK.md "Owner-only actions").

/** A status capability: the host reads `callerAgentMarker` on pairing.createOffer. */
export const FORK_PAIRING_PERSON_RUNTIME_CAPABILITY = 'fork.pairing.person.v1' as const
/** BAD-1485: the host takes the caller report on pairing.revokeDevice, whose params are strict. */
export const FORK_PAIRING_REVOKE_PERSON_RUNTIME_CAPABILITY =
  'fork.pairing.revoke-person.v1' as const
/** BAD-1727: the host takes the caller report on desktop.openMobilePairing, whose params are strict. */
export const FORK_PAIR_MOBILE_PERSON_RUNTIME_CAPABILITY = 'fork.pairing.mobile-person.v1' as const
/** BAD-1999: the host takes the caller report on fork.cloudInvites.*, whose params are strict. */
export const FORK_CLOUD_INVITES_PERSON_RUNTIME_CAPABILITY = 'fork.cloud-invites.person.v1' as const

/** Variables an agent's own shell carries and a person's plain terminal pane does not: Orca strips
 *  them from the panes it starts (stripInheritedAgentSessionEnv) and sets its own only for agents. */
export const PAIRING_AGENT_ENV_MARKERS = [
  'CLAUDECODE',
  // ast-grep-ignore: claude-chat-entrypoint-owner -- read only, to tell an agent's shell from a person's; never set
  'CLAUDE_CODE_ENTRYPOINT',
  'CODEX_THREAD_ID',
  'CODEX_SESSION_ID',
  'GEMINI_CLI',
  'ORCA_AGENT_SESSION_ID',
  'ORCA_AGENT_SESSION_TOOL_TOKEN',
  'ORCA_BOT_TOOLS_TOKEN',
  'ORCA_MCP_TOKEN'
] as const

export const PAIRING_AGENT_MARKER_MAX_LENGTH = 64

/** The first agent marker set in this environment, by name; undefined in a person's plain shell. */
export function pairingAgentMarker(
  env: Readonly<Record<string, string | undefined>>
): string | undefined {
  return PAIRING_AGENT_ENV_MARKERS.find((name) => (env[name]?.trim() ?? '') !== '')
}

/** What the CLI reports of its caller; the host reads it for every action below. */
export type PairingCallerReport = {
  callerAgentMarker?: string
  callerTerminalHandle?: string
  /** BAD-1746: the agent's `--reason`, shown in the person's question as its own words. */
  callerReason?: string
}

/** The CLI's own report: its first agent marker and the terminal it runs in. */
export function pairingCallerReport(
  env: Readonly<Record<string, string | undefined>>
): PairingCallerReport {
  const marker = pairingAgentMarker(env)
  const handle = env.ORCA_TERMINAL_HANDLE?.trim()
  return {
    ...(marker ? { callerAgentMarker: marker } : {}),
    ...(handle ? { callerTerminalHandle: handle.slice(0, 256) } : {})
  }
}

/** Grants access to this computer (BAD-1374). */
type PairingAccessAction = 'pair-link' | 'pair-desktop-control' | 'pair-mobile' | 'approve-device'

/** BAD-1393: the owner's controls over agents and devices; engaging Pause all is not one. */
export type OwnerControlAction =
  | 'resume-all'
  | 'command-guard-rule'
  | 'guard-setting'
  | 'deny-device'
  | 'revoke-device'
  // BAD-2374: whether a paired device that goes unused keeps its access.
  | 'keep-device'
  // BAD-2358: where backups of Orca's state go, their key, and making one, which drops the oldest.
  | 'state-backup'
  | 'reset-bot-homes'
  // BAD-1443: `orca guards resume`, `guards cap` and `guards automation-cap`.
  | 'guard-resume'
  | 'guard-cap'
  | 'automation-cap'
  // BAD-2210: `orca guards wake-limit`.
  | 'wake-limit'
  // BAD-1479: `orca bot set --resume` releases a paused bot's held mail; `--pause` drops its unread requests.
  | 'bot-resume'
  | 'bot-pause'
  // BAD-1541: `orca agent restart` of a chat that is not the calling agent's own.
  | 'agent-restart'
  // BAD-1542: an agent's edit, removal or Run now of an automation its own bot or chat did not make.
  | 'automation-change'
  // BAD-2103: an agent switching its own automation back on after a person switched it off.
  | 'automation-switch-on'
  // BAD-2114: an agent running its own automation, or making it again, after a person switched it off.
  | 'automation-switched-off'
  // BAD-1577: spending a Claude usage reset or a Codex reset credit.
  | 'spend-usage-reset'
  // BAD-1584: `orca inbox pause --resume` of a chat a person paused in the Decision inbox.
  | 'inbox-resume'
  // BAD-1626: `orca inbox answer` or `orca inbox pause` on another feature's Decision inbox row.
  | 'inbox-source'
  // BAD-1868: letting everyone who can ask a bot approve its tool requests from a chat app.
  | 'bot-approvers'
  // BAD-1683: `orca servers update` and `rollback`, and a server's own fork.serverUpdate.apply and rollback.
  | 'server-update'
  // BAD-1689: the target's ticket for a workspace move, which lets the move set the new workspace's review base.
  | 'worktree-move-begin'
  // BAD-1734: upstream's bots.telegram methods, which no orca command calls, spoken by hand.
  | 'telegram-bot'
  // BAD-1735: upstream's updater.check, updater.download and updater.install, spoken by hand.
  | 'host-update'
  // BAD-1742: upstream's bots.discord methods, which no orca command calls, spoken by hand.
  | 'discord-bot'
  // BAD-1760: upstream's bots.github, bots.linear, bots.slack, bots.lark and bots.teams setup methods, spoken by hand.
  | 'connector-setup'
  // BAD-1788: upstream's agentCliUpdate.run and agentCliUpdate.autoRun, spoken by hand.
  | 'agent-cli-update'
  // BAD-1782: upstream's workspaceCleanup.applyRules and deleteOldOrcaChats, from anyone but a person.
  | 'workspace-cleanup'
  // BAD-1822: agentSession.setOption that widens a chat's permission mode, from anyone but a person.
  | 'chat-permission'
  // BAD-1823: `orca environment update`, `rollback`, `recover`, `stop` and `forget` on a server deployed over SSH.
  | 'managed-server'
  // BAD-1827: upstream's managedRuntime.install and managedRuntime.remove, spoken by hand.
  | 'managed-runtime'
  // BAD-1971: a paired computer's `orca bot post --to owner`.
  | 'bot-post-owner'
  // BAD-2051, BAD-2075: a paired computer's write in a connected app (connector.act).
  | 'bot-chat-act'
  // BAD-1959: a chat reply's file outside the chat's workspace and Orca's attachments folder.
  | 'connector-file-out'
  // BAD-1999: `orca cloud invite revoke`, which signs the person out of Blackfish Cloud everywhere.
  | 'cloud-invite-revoke'
  // BAD-2020: an agent's repo.update that sets or clears a project's GitHub account binding.
  | 'repo-gh-account'
  // BAD-2058: worktree.runApprovedSetup with a setup hash the host never approved, from anyone but a person.
  | 'run-approved-setup'
  // BAD-2053: `orca agent custom add` and `env set|unset`, the program a chat or a bot runs.
  | 'custom-acp-agent'
  // BAD-2081: accounts.continueLimitedAgents, which no orca command calls, spoken by hand.
  | 'continue-limited-agents'
  // BAD-2102: upstream's github.submitPRReview, which approves as the owner, spoken by hand.
  | 'github-review'
  // BAD-2123: upstream's github.mergePR, github.setPRAutoMerge and gitlab.mergeMR, spoken by hand.
  | 'pr-merge'
  // BAD-2186: `orca computer ... --restore-window` and `launch-app --activate`.
  | 'computer-foreground'
  // BAD-2240: `orca` browser commands on a tab a person opened, or reading cookies.
  | 'browser-tab'

export type PairingPersonAction = PairingAccessAction | OwnerControlAction

export const PAIRING_PERSON_ACTION_TEXT: Record<PairingPersonAction, string> = {
  'pair-link': 'a pairing link (access to this computer)',
  'pair-desktop-control': 'a pairing link that also controls this desktop',
  'pair-mobile': 'a phone pairing code',
  'approve-device': 'approval of a waiting device',
  'resume-all': 'releasing Pause all',
  'command-guard-rule': 'a change to a command guard rule',
  'guard-setting':
    'a change to an owner-only setting (one that limits agents, or an address or command the app uses)',
  'deny-device': 'denying a waiting device',
  'revoke-device': 'removing a paired device',
  'keep-device': 'choosing whether a paired device keeps its access when nobody uses it',
  'state-backup': "a change to the backup of Orca's own state, or its key",
  'reset-bot-homes': "clearing a paired computer's bot-homes claim",
  'guard-resume': 'lifting a guard pause',
  'guard-cap': "a change to a chat's or a Run's spend cap",
  'automation-cap': "a change to an automation's spend caps",
  'wake-limit': 'a change to how often a chat may be woken with no person there',
  'bot-resume': 'resuming a paused bot',
  'bot-pause': 'pausing a bot, which drops its unread requests',
  'agent-restart': "restarting another chat's agent",
  'automation-change': "changing or running an automation the agent's own bot or chat did not make",
  'automation-switch-on': 'switching an automation back on that a person switched off',
  'automation-switched-off':
    'running an automation, or making it again, after a person switched it off',
  'spend-usage-reset': "spending one of an account's usage resets, which does not come back",
  'inbox-resume': 'resuming a chat a person paused in the Decision inbox',
  'inbox-source':
    'answering or taking off a Decision inbox row a cap on agents raised (a bot room at its hop limit, a completion contract, the PR babysitter)',
  'bot-approvers':
    "letting everyone on a bot's Who can ask list approve its tool requests from Telegram or Feishu or Lark",
  'server-update':
    'installing a build of Orca on a server, or rolling one back (which build it runs)',
  'worktree-move-begin':
    'moving a workspace onto this host with its review base (the commit its work is reviewed against)',
  'telegram-bot':
    "a bot's Telegram connection (connecting a Telegram bot to it, pairing, disconnecting, or reading its chats and people)",
  'host-update':
    'installing a build of Orca on this host through its updater (checking for a chosen release, downloading or installing it)',
  'discord-bot':
    "a bot's Discord connection (installing Orca's Discord app, joining or leaving a Discord server, its default bot, unlinking a Discord user, or reading its servers and people)",
  'connector-setup':
    "a bot's GitHub, Linear, Slack, Lark or Teams connection (unlinking a person's account, the default bot that answers for them, a Slack grant or app, who its Slack replies post as, connecting, re-keying or dropping a Lark app, or setting up or dropping a Teams app)",
  'agent-cli-update':
    'installing a new build of an agent CLI on this host (which every later session of that agent runs)',
  'workspace-cleanup':
    "new workspace cleanup rules and the removal pass they run, or deleting old Orca chats and turning on deleting a workspace's chats with it",
  'chat-permission':
    "widening a chat's permission mode (which approvals the chat still asks the user for, up to Full access)",
  'managed-server':
    'updating, rolling back, recovering, stopping or unlinking a server this computer deployed over SSH (which can end its running chats and terminals)',
  'managed-runtime':
    "installing or removing Orca's own copy of an agent CLI or its chat server on this host (a removal stops that agent's running chats first)",
  'bot-post-owner':
    "posting a message into the owner's Telegram, Feishu or Lark or iMessage DM as a bot",
  'bot-chat-act':
    'posting, editing, deleting or reacting in Slack, Linear, GitHub or another connected app as a bot',
  'connector-file-out':
    "sending a file from outside the chat's workspace to Telegram, Feishu or Lark or iMessage",
  'cloud-invite-revoke':
    'revoking a Blackfish Cloud invite (which signs that person out of Blackfish Cloud everywhere)',
  'repo-gh-account':
    "choosing which GitHub login a project's gh calls, terminals and chats act as (its GH_TOKEN)",
  'run-approved-setup':
    "running a workspace's orca.yaml setup commands that nobody approved on this computer",
  'custom-acp-agent':
    "saving a custom ACP agent's program, arguments or env (what its chats and bots run)",
  'continue-limited-agents':
    'continuing the chats and terminals a usage limit stopped on the account now selected',
  'github-review':
    'posting a review on a GitHub pull request with your login (approving it, asking for changes or commenting)',
  'pr-merge':
    'merging a GitHub pull request or a GitLab merge request with your login, or changing its auto-merge',
  'computer-foreground':
    'bringing an app to the front and using your own keyboard and pointer in it',
  'browser-tab': 'using a browser tab an agent did not open itself, or reading its cookies'
}

export function isPairingAccessAction(action: PairingPersonAction): boolean {
  return (
    action === 'pair-link' ||
    action === 'pair-desktop-control' ||
    action === 'pair-mobile' ||
    action === 'approve-device'
  )
}

export const FORK_PAIRING_NEEDS_PERSON_CODE = 'pairing_needs_person'

/** How long an agent's request waits for the person's answer in the app. */
export const PAIRING_PERSON_CONFIRM_WAIT_MS = 120_000
