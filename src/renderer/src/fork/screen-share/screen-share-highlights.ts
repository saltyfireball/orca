// BAD-1969 (FORK.md "Screen share mode"): while the mode is on, every key-shaped run and link secret
// in the window's text (chats, settings, dialogs) is painted over through the CSS Custom Highlight
// API. Nothing in the DOM changes, so React's text stays as it is and copying still copies it.
import { findScreenShareSecrets } from '../../../../shared/fork/screen-share-secrets'

export const SCREEN_SHARE_HIGHLIGHT = 'fork-screen-share-secret'

const SKIPPED_PARENTS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE'])
// Shorter text holds no shape the scan knows (the shortest is a 20-character AWS key id).
const MIN_TEXT = 16

/** The ranges of `root`'s text nodes that screen share mode hides. */
export function screenShareSecretRanges(root: Node): Range[] {
  const doc = root.ownerDocument ?? (root as Document)
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  const ranges: Range[] = []
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node.nodeValue ?? ''
    if (text.length < MIN_TEXT || SKIPPED_PARENTS.has(node.parentNode?.nodeName ?? '')) {
      continue
    }
    for (const { start, end } of findScreenShareSecrets(text)) {
      const range = doc.createRange()
      range.setStart(node, start)
      range.setEnd(node, end)
      ranges.push(range)
    }
  }
  return ranges
}

type HighlightRegistry = { set(name: string, value: unknown): void; delete(name: string): void }
type HighlightCtor = new (...ranges: Range[]) => unknown

function registry(): { highlights: HighlightRegistry; Highlight: HighlightCtor } | null {
  const css = globalThis.CSS as unknown as { highlights?: HighlightRegistry } | undefined
  const Highlight = (globalThis as unknown as { Highlight?: HighlightCtor }).Highlight
  return css?.highlights && Highlight ? { highlights: css.highlights, Highlight } : null
}

/** Paints the secrets of `root` now and after each change to its text; returns the stop. */
export function startScreenShareHighlights(root: Element, delayMs = 150): () => void {
  const api = registry()
  if (!api) {
    return () => {}
  }
  let timer: ReturnType<typeof setTimeout> | null = null
  const paint = (): void => {
    timer = null
    api.highlights.set(SCREEN_SHARE_HIGHLIGHT, new api.Highlight(...screenShareSecretRanges(root)))
  }
  const observer = new MutationObserver(() => {
    timer ??= setTimeout(paint, delayMs)
  })
  observer.observe(root, { subtree: true, childList: true, characterData: true })
  paint()
  return () => {
    observer.disconnect()
    if (timer) {
      clearTimeout(timer)
    }
    api.highlights.delete(SCREEN_SHARE_HIGHLIGHT)
  }
}
