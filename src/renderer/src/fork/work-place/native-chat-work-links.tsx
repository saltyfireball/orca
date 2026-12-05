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
import { useAppStore } from '@/store'
import { useTranslate } from '@/i18n/use-translate'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { parseExecutionHostId } from '../../../../shared/execution-host/execution-host'
import {
  forkWorkLinkAddress,
  forkWorkLinkTarget,
  forkWorkMentions,
  type ForkWorkLinkTarget
} from '../../../../shared/fork/work-place'

// Hast property sanitize must let through to the span renderer.
const WORK_PROPERTY = 'dataForkWork'

type MarkdownNode = {
  type: string
  url?: string
  value?: string
  data?: { hName?: string; hProperties?: Record<string, string> }
  children?: MarkdownNode[]
}

function marked(target: ForkWorkLinkTarget): MarkdownNode['data'] {
  return { hName: 'span', hProperties: { [WORK_PROPERTY]: forkWorkLinkAddress(target) } }
}

/** A text's mentions as text nodes, those naming work drawn as work links. */
function splitText(node: MarkdownNode): MarkdownNode[] {
  const text = node.value ?? ''
  const mentions = forkWorkMentions(text)
  if (mentions.length === 0) {
    return [node]
  }
  const parts: MarkdownNode[] = []
  let at = 0
  for (const mention of mentions) {
    if (mention.start > at) {
      parts.push({ type: 'text', value: text.slice(at, mention.start) })
    }
    parts.push({
      type: 'text',
      value: text.slice(mention.start, mention.end),
      data: marked(mention.target)
    })
    at = mention.end
  }
  if (at < text.length) {
    parts.push({ type: 'text', value: text.slice(at) })
  }
  return parts
}

/** One code span that is only a Dispatch or chat id. */
function codeMention(node: MarkdownNode): ForkWorkLinkTarget | null {
  const value = node.value?.trim() ?? ''
  const [mention] = forkWorkMentions(value)
  return mention && mention.start === 0 && mention.end === value.length ? mention.target : null
}

export function markWorkLinks(node: MarkdownNode): void {
  const children = node.children
  if (!children) {
    return
  }
  const next: MarkdownNode[] = []
  for (const child of children) {
    if (child.type === 'link') {
      const target = forkWorkLinkTarget(child.url)
      if (target) {
        child.data = marked(target)
      }
      // Words inside any link stay that link's.
      next.push(child)
      continue
    }
    if (child.type === 'text') {
      next.push(...splitText(child))
      continue
    }
    if (child.type === 'inlineCode') {
      const target = codeMention(child)
      next.push(target ? { type: 'link', url: '', children: [child], data: marked(target) } : child)
      continue
    }
    if (child.type !== 'code' && child.type !== 'html') {
      markWorkLinks(child)
    }
    next.push(child)
  }
  node.children = next
}

/** The chat's own host: the transcript's, else the open workspace's. */
function useChatTarget(): RuntimeClientTarget {
  const owner = useNativeChatVisualOwner()
  const hostId = useAppStore((state) => state.activeWorkspaceExecutionHostId ?? null)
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
