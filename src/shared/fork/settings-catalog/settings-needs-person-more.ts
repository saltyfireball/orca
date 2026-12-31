// FORK.md "Owner-only actions need a person": the rest of settings-access.ts's NEEDS_PERSON, which
// spreads this list in (that file is at its line cap). An agent's `orca settings` write of one of
// these waits for a person, as for every key there.
import type { GlobalSettings } from '../../settings/global-settings-types'

export const FORK_SETTINGS_NEEDS_PERSON_MORE: readonly (keyof GlobalSettings)[] = [
  // BAD-1912: whether text copied on an Android device in a pane lands on the host clipboard the
  // person pastes from.
  'mobileEmulatorAndroidClipboardSync',
  // BAD-2108: the same for the iOS Simulator, off until the person turns it on.
  'mobileEmulatorIosClipboardSync',
  // BAD-2108: whether a restart carries on the turns it cut off, unasked. Upstream v1.4.323 keeps it on
  // the host that restarts, and each turn it starts there spends quota.
  'nativeChatResumeWorkOnRestart',
  // BAD-1998: a harness compaction prepared alongside a running turn (a helper
  // Pi process for Pi), model work the harness starts on its own. Upstream keeps it on the host.
  'nativeChatBackgroundCompaction',
  // BAD-2017: the app's shortcut overrides and the editor's bindings, so the keys the owner uses to
  // stop agents (Pause all among them) stay where the owner put them.
  'keybindings',
  'editorKeybindings',
  // BAD-2016: how many builds and test suites run at once through `orca gate run`, a cap on agents
  // like the agent limit's keys: an agent raising it would let every agent's build run at once.
  'forkGateSlots',
  // BAD-2071: whether the host checks agent CLIs for updates. Since upstream v1.4.319 an owner who
  // never saved agentCliUpdateMode gets auto once this is not false, so turning it on (or resetting
  // it) can start automatic Claude Code installs, which the mode itself asks a person for.
  'checkAgentCliUpdates',
  // BAD-2102: a second agent, run with the owner's account to suggest their next message, and which
  // agent and model that is. Both spend quota beside the chat's own turns.
  'nativeChatPromptSuggestionsFallback',
  'nativeChatPromptSuggestionPredictor',
  // v1.4.326 merge (BAD-2162): how every bot works and where it asks its owner, which upstream also
  // keeps for the owner, and the saved commands set aside because this version lacks their agent.
  'botCodeWork',
  'botQuestions',
  'terminalQuickCommandsUnavailable',
  // v1.4.328 merge (BAD-2255): upstream's custom ACP and terminal agents. Each is a program this
  // host runs, as `forkCustomAcpAgents` is, so an agent's save of one waits for a person (BAD-2053).
  'customAcpAgents',
  'customCliAgents',
  // v1.4.328 merge (BAD-2255): what Escape does to a running turn, one of the keys the owner stops
  // agents with, and which MCP servers' own pages open in a chat, with the ones the owner hid.
  'nativeChatEscapeToStop',
  'nativeChatMcpApps',
  'nativeChatHiddenMcpAppServers',
  // v1.4.329 merge (BAD-2289): whether a server with no window installs new builds by itself, as
  // forkServerUpdateAuto, and which providers' accounts may switch by themselves, one part of
  // automaticAccountSwitching.
  'serverAutomaticUpdates',
  'automaticAccountSwitchingByProvider'
]
