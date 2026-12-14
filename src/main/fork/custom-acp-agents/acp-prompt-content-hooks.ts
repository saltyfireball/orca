// Fork hooks for acp-prompt-content.ts (BAD-1470). That upstream file sits at max-lines, so the
// attached store files a custom ACP agent takes as embedded resources are found here.
import type { AgentJournalMessageItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { ContentBlock } from '../../acp/generated/acp-protocol.generated'
import type { AcpLaunchSpec } from '../../acp/launch/acp-launch-contract'
import type { AcpStructuredConnection } from '../../acp/process/acp-structured-connection'
import { getAgentSessionAttachmentStore } from '../../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import { customAcpAttachmentResources } from './custom-acp-attachment-resources'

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
