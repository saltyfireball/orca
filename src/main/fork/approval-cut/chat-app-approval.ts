// Fork BAD-2241: a chat app's approval that cannot show the whole request says how much is missing and
// can only be refused there; Orca has the rest.
import { forkCutCharacters } from '#shared/fork/approval-cut'
import type {
  AgentJournalApprovalItem,
  AgentJournalPromptOption
} from '#shared/agent-session/journal/agent-session-journal-types'
import type { ConnectorSource } from '#shared/connectors/external-conversation-link'
import { capUtf8 } from '../../connector-cloud/connector-snapshot'

export type ForkChatApproval = {
  summary?: string
  missing: number
  /** BAD-2322: the rules of "Allow for this session" had no room, so it is not offered there. */
  withoutSession?: true
}

// A Lark card's title takes 256 bytes with its own words; elsewhere the tool stands before the summary.
const TOOL_ROOM: Partial<Record<ConnectorSource, number>> = { lark: 200 }
const OTHER_TOOL_ROOM = 2048

/** How much of the tool's name the app's card leaves out. */
export const forkToolCut = (tool: string, source: ConnectorSource): number =>
  forkCutCharacters(tool, capUtf8(tool, TOOL_ROOM[source] ?? OTHER_TOOL_ROOM))

export const forkMissingNote = (missing: number): string =>
  `${missing} more characters of this request are not shown here. To allow it, open it in Orca and read all of it.`

/** The answers a chat app may give: with words missing, only the refusals; with rules missing, none that lasts. */
export const forkChatOptions = (
  { options }: Pick<AgentJournalApprovalItem, 'options'>,
  { missing, withoutSession }: Pick<ForkChatApproval, 'missing' | 'withoutSession'>
): AgentJournalPromptOption[] =>
  missing > 0
    ? options.filter(({ intent }) => intent?.startsWith('reject'))
    : withoutSession
      ? options.filter(({ intent }) => intent !== 'allow_always')
      : options
