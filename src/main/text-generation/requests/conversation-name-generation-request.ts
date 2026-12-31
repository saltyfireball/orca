import {
  renderConversationNamePrompt,
  sanitizeGeneratedConversationName,
  type ConversationNameContext
} from '#shared/source-control/ai/generation/conversation-name-generation'
import { forkInertNamingContext, forkWriterAnswer } from '#shared/fork/inert-generation-context'
import type { ResolvedSourceControlAiGenerationParams } from '#shared/source-control/ai/source-control-ai-operation-resolution'
import { chatNamingFailure } from '#shared/text-generation/chat-naming-failure-copy'
import { captureAgentGenerationFailureOutput } from '../failures/agent-failure-output'
import { runGenerationRequest } from '../agent-generation-request'
import type {
  CommitMessageGenerationTarget,
  GenerateConversationNameResult,
  SpawnSourceControlAgent
} from '../source-control-text-generation-types'

export async function generateConversationName(input: {
  context: ConversationNameContext
  params: ResolvedSourceControlAiGenerationParams
  target: CommitMessageGenerationTarget
  spawnAgent: SpawnSourceControlAgent
  shouldExecute?: () => boolean
}): Promise<GenerateConversationNameResult> {
  const { context, params } = input
  // Fork (BAD-2297): the first message may hold an issue's text.
  const prompt = renderConversationNamePrompt(
    forkInertNamingContext(context, params.agentId),
    params
  )

  const result = await runGenerationRequest({
    ...input,
    prompt,
    operation: 'conversation-name'
  })
  if (!result.success) {
    return result
  }

  const name = sanitizeGeneratedConversationName(forkWriterAnswer(result.rawOutput, params.agentId))
  return name
    ? { success: true, name, agentLabel: result.agentLabel }
    : {
        success: false,
        ...chatNamingFailure('chatNameEmptyAfterSanitization'),
        failureOutput:
          captureAgentGenerationFailureOutput(
            result.agentLabel ?? params.agentId,
            0,
            result.rawOutput,
            ''
          ) ?? undefined
      }
}
