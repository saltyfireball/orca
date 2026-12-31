// Fork hooks for acp-prompt-content.ts (BAD-1470). That upstream file sits at max-lines, so the
// attached store files a custom ACP agent takes as embedded resources are found here.
import type { AgentJournalMessageItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { ContentBlock } from '../../acp/generated/acp-protocol.generated'
import type { AcpLaunchSpec } from '../../acp/launch/acp-launch-contract'
import type { AcpStructuredConnection } from '../../acp/process/acp-structured-connection'
import { getAgentSessionAttachmentStore } from '../../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import { customAcpAttachmentResources } from './custom-acp-attachment-resources'
// Upstream's own, re-exported so acp-prompt-content.ts keeps one import line for the fork.
export { acpSessionAcceptsImages } from '../../acp/protocol/acp-image-capability'
export { acpFileMentionLinks } from '../../acp/turns/acp-file-mention-links'
export { isAcpWithheldCommand } from '../../acp/options/acp-session-slash-command'
// BAD-2294: other people's words in the prompts Orca writes.
export { withForkOutsideWords } from '../agy-outside-words/agy-outside-words'
// Read when a prompt is built, never at load: acp-prompt-content.ts imports this module.
import {
  ACP_PROMPT_LINE_BUDGET,
  ACP_PROMPT_PER_ATTACHMENT_MAX_BYTES
} from '../../acp/turns/acp-prompt-content'

/** The attachment store whose files ride as embedded resources, for an agent whose dialect
 *  embeds attachments and whose initialize advertises `embeddedContext`. */
export async function acpEmbeddedAttachmentRoot(session: {
  spec: Pick<AcpLaunchSpec, 'dialect'>
  connection: Pick<AcpStructuredConnection, 'initialize'>
}): Promise<string | undefined> {
  if (!session.spec.dialect.embedsAttachments) {
    return undefined
  }
  const initialized = await session.connection.initialize()
  return initialized.agentCapabilities?.promptCapabilities?.embeddedContext === true
    ? getAgentSessionAttachmentStore()?.rootDir
    : undefined
}

/** Each attached store file the prompt's text references, embedded within what is left of the
 *  line budget after `blocks`. An image the agent takes as an image block is not embedded again. */
export async function acpAttachmentResourceBlocks(
  blocks: readonly ContentBlock[],
  body: AgentJournalMessageItem,
  acceptsImages: boolean,
  storeRoot: string,
  limits: { perFileBytes: number; lineBudget: number; signal: AbortSignal }
): Promise<ContentBlock[]> {
  const texts = blocks.flatMap((block, index) =>
    block.type === 'text' && !(acceptsImages && body.blocks[index]?.type === 'image-ref')
      ? [block.text]
      : []
  )
  const used =
    2 + blocks.length + blocks.reduce((n, b) => n + Buffer.byteLength(JSON.stringify(b)), 0)
  return await customAcpAttachmentResources(texts, storeRoot, {
    perFileBytes: limits.perFileBytes,
    encodedBudget: limits.lineBudget - used,
    signal: limits.signal
  })
}

/** Adds the attached store files to `blocks` within upstream's per-file and line limits, when the
 *  agent embeds attachments (`storeRoot` set). acp-prompt-content.ts sits at max-lines (v1.4.310). */
export async function pushAttachmentResources(
  blocks: ContentBlock[],
  body: AgentJournalMessageItem,
  acceptsImages: boolean,
  storeRoot: string | undefined,
  signal: AbortSignal
): Promise<void> {
  if (storeRoot !== undefined) {
    blocks.push(
      ...(await acpAttachmentResourceBlocks(blocks, body, acceptsImages, storeRoot, {
        perFileBytes: ACP_PROMPT_PER_ATTACHMENT_MAX_BYTES,
        lineBudget: ACP_PROMPT_LINE_BUDGET,
        signal
      }))
    )
  }
}
