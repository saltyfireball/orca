// BAD-1471 (FORK.md "Where work happens"): the workers and chats a chat's Markdown names, as links the
// desktop and the phone both open. `[words](dispatch:<id>)`, `[words](orca_session_id:<id>)` and
// `[words](chat:<id>)` are links already; `dispatch:ctx_...`, a bare `ctx_...` id and
// `orca_session_id:...` in plain words, or alone in one code span, become links. Words inside another
// link, code blocks and raw HTML stay as they are.
import {
  forkWorkLinkAddress,
  forkWorkLinkTarget,
  forkWorkMentions,
  type ForkWorkLinkTarget
} from './work-place'

/** The mdast fields this reads and writes; a Markdown tree from either platform's parser. */
export type ForkWorkMarkdownNode = {
  type: string
  url?: string
  value?: string
  data?: unknown
  children?: ForkWorkMarkdownNode[]
}

/** Called for each link that names a worker or chat, the agent's own links and the ones made here. */
export type ForkWorkLinkMark = (link: ForkWorkMarkdownNode, target: ForkWorkLinkTarget) => void

function workLink(
  target: ForkWorkLinkTarget,
  children: ForkWorkMarkdownNode[],
  mark: ForkWorkLinkMark | undefined
): ForkWorkMarkdownNode {
  const link: ForkWorkMarkdownNode = { type: 'link', url: forkWorkLinkAddress(target), children }
  mark?.(link, target)
  return link
}

/** A text's mentions split out as links. */
function splitText(
  node: ForkWorkMarkdownNode,
  mark: ForkWorkLinkMark | undefined
): ForkWorkMarkdownNode[] {
  const text = node.value ?? ''
  const mentions = forkWorkMentions(text)
  if (mentions.length === 0) {
    return [node]
  }
  const parts: ForkWorkMarkdownNode[] = []
  let at = 0
  for (const mention of mentions) {
    if (mention.start > at) {
      parts.push({ type: 'text', value: text.slice(at, mention.start) })
    }
    parts.push(
      workLink(
        mention.target,
        [{ type: 'text', value: text.slice(mention.start, mention.end) }],
        mark
      )
    )
    at = mention.end
  }
  if (at < text.length) {
    parts.push({ type: 'text', value: text.slice(at) })
  }
  return parts
}

/** One code span that is only a Dispatch or chat id. */
function codeTarget(node: ForkWorkMarkdownNode): ForkWorkLinkTarget | null {
  const value = node.value?.trim() ?? ''
  const [mention] = forkWorkMentions(value)
  return mention && mention.start === 0 && mention.end === value.length ? mention.target : null
}

/** Turns the workers and chats a tree names into links, in place; `mark` sees each such link. */
export function linkForkWorkMentions(node: ForkWorkMarkdownNode, mark?: ForkWorkLinkMark): void {
  const children = node.children
  if (!children) {
    return
  }
  const next: ForkWorkMarkdownNode[] = []
  for (const child of children) {
    if (child.type === 'link') {
      const target = forkWorkLinkTarget(child.url)
      if (target) {
        mark?.(child, target)
      }
      // Words inside any link stay that link's.
      next.push(child)
      continue
    }
    if (child.type === 'text') {
      next.push(...splitText(child, mark))
      continue
    }
    if (child.type === 'inlineCode') {
      const target = codeTarget(child)
      next.push(target ? workLink(target, [child], mark) : child)
      continue
    }
    if (child.type !== 'code' && child.type !== 'html') {
      linkForkWorkMentions(child, mark)
    }
    next.push(child)
  }
  node.children = next
}
