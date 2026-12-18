// BAD-1471 (FORK.md "Where work happens"): a worker or chat an agent names in a chat opens on a click.
// `[words](dispatch:<id>)` and `[words](orca_session_id:<id>)` (or `chat:<id>`, as `orca bot chats`
// prints it) are links, and so are `dispatch:ctx_...`, a bare `ctx_...` id and `orca_session_id:...`
// written in plain words or as one code span. They open on the chat's own host, which finds a worker on
// a paired server too.
import type { ComponentPropsWithoutRef, ElementType, KeyboardEvent, MouseEvent } from 'react'
import type { Components, ExtraProps } from 'react-markdown'
import type { CommentMarkdownExtension } from '@/components/comment-markdown/CommentMarkdown'
import { useNativeChatVisualOwner } from '@/components/native-chat/media/visuals/native-chat-visual-owner'
import { openOrchestrationWorker } from '@/lib/open-orchestration-worker'
import { openOrchestrationDispatch } from '@/lib/agent-session/open/open-agent-message-sender'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { createNativeChatItemLinkExtension } from '@/components/native-chat/markdown/native-chat-markdown-item-links'
import { useTranslate } from '@/i18n/use-translate'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { parseExecutionHostId } from '../../../../shared/execution-host/execution-host'
import {
  forkWorkLinkAddress,
  forkWorkLinkTarget,
  type ForkWorkLinkTarget
} from '../../../../shared/fork/work-place'
import {
  linkForkWorkMentions,
  type ForkWorkMarkdownNode
} from '../../../../shared/fork/work-place-markdown'

// Hast property sanitize must let through to the span renderer.
const WORK_PROPERTY = 'dataForkWork'

function marked(target: ForkWorkLinkTarget): Record<string, unknown> {
  return { hName: 'span', hProperties: { [WORK_PROPERTY]: forkWorkLinkAddress(target) } }
}

/** Every link naming a worker or chat, the agent's own and the ones its words make, as a work span. */
export function markWorkLinks(node: ForkWorkMarkdownNode): void {
  linkForkWorkMentions(node, (link, target) => {
    link.data = marked(target)
  })
}

/** The chat's own host: the transcript's, else the open workspace's. */
function useChatTarget(): RuntimeClientTarget {
  const owner = useNativeChatVisualOwner()
  const hostId = useAppStoreKey('activeWorkspaceExecutionHostId', (id) => id ?? null)
  if (owner) {
    return owner.target
  }
  const host = hostId ? parseExecutionHostId(hostId) : null
  return host?.kind === 'runtime'
    ? { kind: 'environment', environmentId: host.id }
    : { kind: 'local' }
}

export function openForkWorkLink(
  target: ForkWorkLinkTarget,
  label: string,
  host: RuntimeClientTarget
): void {
  if (target.kind === 'dispatch') {
    openOrchestrationWorker(
      { dispatchId: target.id, title: label, worktreeId: null, chatSessionId: null },
      host
    )
    return
  }
  void openOrchestrationDispatch(forkWorkLinkAddress(target), label, host)
}

function WorkLink({
  address,
  children
}: {
  address: string
  children: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const host = useChatTarget()
  const target = forkWorkLinkTarget(address)
  if (!target) {
    return <>{children}</>
  }
  const label =
    target.kind === 'dispatch'
      ? t('fork.workPlace.link.worker', 'Open the worker')
      : t('fork.workPlace.link.chat', 'Open the chat')
  const open = (event: MouseEvent | KeyboardEvent): void => {
    event.preventDefault()
    event.stopPropagation()
    openForkWorkLink(target, label, host)
  }
  return (
    <a
      role="link"
      tabIndex={0}
      data-fork-work-link={address}
      title={label}
      className="cursor-pointer underline underline-offset-2"
      onClick={open}
      onKeyDown={(event) => {
        if (event.key === 'Enter') {
          open(event)
        }
      }}
    >
      {children}
    </a>
  )
}

type SpanProps = ComponentPropsWithoutRef<'span'> & ExtraProps

/** Work links; `span` draws every other span (item links, mentions, visuals). */
export function createForkWorkLinkExtension(
  span?: Components['span']
): Pick<CommentMarkdownExtension, 'remarkPlugins' | 'sanitizeAttributes' | 'components'> {
  const Span: ElementType = span ?? 'span'
  function WorkLinkSpan({
    'data-fork-work': address,
    ...props
  }: SpanProps & { 'data-fork-work'?: string }): React.JSX.Element {
    return address === undefined ? (
      <Span {...props} />
    ) : (
      <WorkLink address={address}>{props.children}</WorkLink>
    )
  }
  return {
    remarkPlugins: [() => markWorkLinks],
    sanitizeAttributes: { span: [WORK_PROPERTY] },
    components: { span: WorkLinkSpan }
  }
}

/** v1.4.314 merge (max-lines): upstream's item link extension with the work links laid over it, as
 *  NativeChatMarkdown.tsx's one fork import. */
export function createForkItemAndWorkLinkExtension(
  span?: Components['span']
): Pick<CommentMarkdownExtension, 'remarkPlugins' | 'sanitizeAttributes' | 'components'> {
  const items = createNativeChatItemLinkExtension(span)
  const work = createForkWorkLinkExtension(items.components.span)
  return {
    remarkPlugins: [...items.remarkPlugins, ...work.remarkPlugins],
    sanitizeAttributes: {
      ...items.sanitizeAttributes,
      span: [...(items.sanitizeAttributes.span ?? []), ...(work.sanitizeAttributes.span ?? [])]
    },
    components: { ...items.components, ...work.components }
  }
}
