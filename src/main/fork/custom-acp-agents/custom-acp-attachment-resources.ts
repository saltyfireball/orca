// BAD-1470: a custom ACP agent's program may hand its turns to a service on another computer, so
// an attachment's path on this host is no use to it. When the agent advertises
// `promptCapabilities.embeddedContext`, each file the message attaches from this host's chat
// attachment store rides along as an embedded `resource` block with its bytes.
import { realpath } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { nativeChatTextAttachmentParts } from '../../../shared/native-chat/attachments/native-chat-text-attachment-references'
import { agentInlineImageMimeType } from '../../../shared/native-chat/input/composer/agent-inline-image-types'
import { readNodeFileWithinLimit } from '../../../shared/file-content/node-bounded-file-reader'
import { parseAgentSessionAttachmentStorePath } from '../../native-chat/agent-session-attachments/agent-session-attachment-references'
import type { ContentBlock } from '../../acp/generated/acp-protocol.generated'

const utf8 = new TextDecoder('utf-8', { fatal: true })

function asText(data: Buffer): string | null {
  try {
    const text = utf8.decode(data)
    return text.includes('\u0000') ? null : text
  } catch {
    return null
  }
}

/** The store paths `texts` reference with `@path`, in order, each once. Only committed files
 *  directly inside `storeRoot` count: any other `@path` (a workspace file, a path an agent's mail
 *  names) is never read here. */
export function customAcpAttachmentPaths(texts: readonly string[], storeRoot: string): string[] {
  const paths = new Set<string>()
  for (const text of texts) {
    for (const part of nativeChatTextAttachmentParts(text, true, (path) =>
      Boolean(parseAgentSessionAttachmentStorePath(storeRoot, path))
    )) {
      if (part.path) {
        paths.add(part.path)
      }
    }
  }
  return [...paths]
}

/** One embedded resource per attached store file, while each fits `perFileBytes` and the encoded
 *  blocks together fit `encodedBudget`. A file that does not fit, is gone or is not a regular file
 *  keeps only its `@path` reference in the text. */
export async function customAcpAttachmentResources(
  texts: readonly string[],
  storeRoot: string,
  limits: { perFileBytes: number; encodedBudget: number; signal: AbortSignal }
): Promise<ContentBlock[]> {
  const paths = customAcpAttachmentPaths(texts, storeRoot)
  if (paths.length === 0) {
    return []
  }
  const realRoot = await realpath(storeRoot).catch(() => null)
  if (!realRoot) {
    return []
  }
  const blocks: ContentBlock[] = []
  let left = limits.encodedBudget
  for (const path of paths) {
    // A link inside the store must not lead out of it.
    const real = await realpath(path).catch(() => null)
    if (!real || !parseAgentSessionAttachmentStorePath(realRoot, real)) {
      continue
    }
    const maxBytes = Math.min(limits.perFileBytes, Math.floor((Math.max(0, left) * 3) / 4))
    if (maxBytes <= 0) {
      break
    }
    let data: Buffer
    try {
      data = (
        await readNodeFileWithinLimit(real, maxBytes, {
          regularFileOnly: true,
          signal: limits.signal
        })
      ).buffer
    } catch (error) {
      if (limits.signal.aborted) {
        // Out of read time: the turn goes with what is embedded; the rest stay references.
        break
      }
      if (!(error instanceof Error)) {
        throw error
      }
      // Too large, gone since the claim, or not a regular file: the reference stays text.
      continue
    }
    const uri = pathToFileURL(path).href
    const imageType = agentInlineImageMimeType(path)
    const text = imageType ? null : asText(data)
    const block: ContentBlock = {
      type: 'resource',
      resource:
        text !== null
          ? { uri, mimeType: 'text/plain', text }
          : {
              uri,
              ...(imageType ? { mimeType: imageType } : {}),
              blob: data.toString('base64')
            }
    }
    const bytes = Buffer.byteLength(JSON.stringify(block)) + 1
    if (bytes > left) {
      continue
    }
    left -= bytes
    blocks.push(block)
  }
  return blocks
}
