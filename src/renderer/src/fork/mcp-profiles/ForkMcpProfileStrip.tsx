// FORK.md "MCP profiles": a chat's MCP profile, in the chat's status area.
// Shown once any profile setting is in use. Choosing another profile applies at the chat's next
// start; a new chat that has not sent its first message starts with it.
import {
  FORK_MCP_PROFILE_ALL,
  FORK_MCP_PROFILE_CHAT_AGENTS,
  FORK_MCP_PROFILE_NONE,
  forkMcpProfileConfigOf,
  forkMcpProfilesInUse,
  type ForkMcpChatInfo
} from '../../../../shared/fork/mcp-profiles'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useForkMcpChat } from './use-fork-mcp-chat'

const DEFAULT_VALUE = ''

function serversText(t: Translate, chat: ForkMcpChatInfo): string {
  const last = chat.last
  if (!last) {
    return t('fork.mcpProfiles.strip.notStarted', 'Not started with a profile yet.')
  }
  if (!last.applied) {
    return last.skipped
      ? t('fork.mcpProfiles.strip.skipped', 'Running with every server: {{reason}}', {
          reason: last.skipped
        })
      : t('fork.mcpProfiles.strip.every', 'Running with every server.')
  }
  const running = last.servers.length
    ? t('fork.mcpProfiles.strip.servers', 'Running with: {{servers}}', {
        servers: last.servers.join(', ')
      })
    : t('fork.mcpProfiles.strip.noServers', 'Running with no MCP servers.')
  const left = hostDroppedText(t, chat)
  return left ? `${running} ${left}` : running
}

/** BAD-1377: the servers of Orca's MCP list the profile left out of this chat. */
function hostDroppedText(t: Translate, chat: ForkMcpChatInfo): string | null {
  const dropped = chat.last?.applied ? (chat.last.hostDropped ?? []) : []
  return dropped.length
    ? t('fork.mcpProfiles.strip.hostDropped', "Left out from Orca's MCP list: {{servers}}", {
        servers: dropped.join(', ')
      })
    : null
}

export function ForkMcpProfileStrip({
  sessionId,
  agent
}: {
  sessionId: string
  /** The pane's agent. A chat that has not started has no record yet, so main cannot name it. */
  agent?: string
}): React.JSX.Element | null {
  const t = useTranslate()
  const settings = useAppStoreKey('settings')
  const { chat, choose } = useForkMcpChat(sessionId)
  const config = forkMcpProfileConfigOf(settings ?? {})
  if (
    !chat ||
    !(
      chat.supported ||
      (chat.provider === null && agent && FORK_MCP_PROFILE_CHAT_AGENTS.includes(agent))
    )
  ) {
    return null
  }
  if (!forkMcpProfilesInUse(config) && !chat.chosen && !chat.last?.applied) {
    return null
  }
  const running = chat.last?.profile ?? chat.next.profile
  const names = [FORK_MCP_PROFILE_ALL, FORK_MCP_PROFILE_NONE, ...config.profiles.map((p) => p.name)]
  const label = t('fork.mcpProfiles.strip.label', 'MCP profile')
  const hostLeft = hostDroppedText(t, chat)
  return (
    <div
      className="mx-3 mb-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground"
      title={serversText(t, chat)}
    >
      <span>
        {label}: <span className="font-medium text-foreground">{running}</span>
        {/* Nothing recorded yet: the name is what the next start uses, not what runs now. */}
        {chat.last ? null : ` ${t('fork.mcpProfiles.strip.fromNextStart', '(from next start)')}`}
      </span>
      <select
        aria-label={label}
        className="h-6 rounded border border-border bg-background px-1 text-xs"
        value={chat.chosen ?? DEFAULT_VALUE}
        onChange={(event) =>
          choose(event.target.value === DEFAULT_VALUE ? null : event.target.value)
        }
      >
        <option value={DEFAULT_VALUE}>
          {chat.chosen
            ? t('fork.mcpProfiles.strip.defaultPlain', 'Default')
            : t('fork.mcpProfiles.strip.default', 'Default ({{profile}})', {
                profile: chat.next.profile
              })}
        </option>
        {names.map((name) => (
          <option key={name} value={name}>
            {name}
          </option>
        ))}
      </select>
      {chat.changePending ? (
        <span>
          {t(
            'fork.mcpProfiles.strip.pending',
            'Switches to {{profile}} when this chat next starts.',
            { profile: chat.next.profile }
          )}
        </span>
      ) : null}
      {hostLeft ? <span>{hostLeft}</span> : null}
      {chat.last?.skipped ? (
        <span className="text-amber-600 dark:text-amber-400">
          {t('fork.mcpProfiles.strip.notApplied', 'Profile not applied')}
        </span>
      ) : null}
    </div>
  )
}
