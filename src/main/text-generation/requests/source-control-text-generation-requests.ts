import {
  buildCommitMessagePrompt,
  splitGeneratedCommitMessage,
  type CommitMessageDraftContext
} from '../../../shared/source-control/ai/generation/commit-message-generation'
import {
  buildPullRequestFieldsPrompt,
  parseGeneratedPullRequestFields,
  type GeneratedPullRequestFields,
  type PullRequestDraftContext
} from '../../../shared/source-control/ai/generation/pull-request-generation'
import {
  buildBranchNamePrompt,
  humanizeBranchSlug,
  sanitizeBranchSlug,
  type BranchNameWorkContext
} from '../../../shared/source-control/ai/naming/branch-name-from-work'
import { sanitizeGeneratedConversationName } from '#shared/source-control/ai/generation/conversation-name-generation'
import {
  cleanGeneratedCommitMessage,
  stripPrefilledReasoningPreamble
} from '../../../shared/source-control/ai/generation/commit-message-agent-output'
import {
  STAGED_DIFF_BYTE_BUDGET,
  truncateDiffForPrompt
} from '../../../shared/source-control/ai/generation/commit-message-prompt'
import { isCustomAgentId } from '../../../shared/source-control/ai/generation/commit-message-agent-spec'
import { planCommitMessageGeneration } from '../../../shared/source-control/ai/generation/commit-message-plan'
import {
  forkInertCommitContext,
  forkInertNamingContext,
  forkInertPullRequestContext,
  forkWriterAnswer
} from '#shared/fork/inert-generation-context'
import type { ResolvedSourceControlAiGenerationParams } from '../../../shared/source-control/ai/source-control-ai-operation-resolution'
import { formatLinkedIssueTemplateValue } from '../../../shared/source-control/ai/recipes/source-control-ai-action-variables'
import { renderSourceControlActionCommandTemplate } from '../../../shared/source-control/ai/recipes/source-control-ai-actions'
import {
  textGenerationFailure,
  textGenerationFailureCodeFields
} from '../../../shared/text-generation/text-generation-failure-copy'
import { captureAgentGenerationFailureOutput } from '../failures/agent-failure-output'
import { commandBackslashMode, runGenerationRequest } from '../agent-generation-request'
import { fitsLocalCommandLine } from '../execution/source-control-command-line-budget'
import type {
  CommitMessageGenerationTarget,
  GenerateBranchNameResult,
  GenerateCommitMessageResult,
  GeneratePullRequestFieldsResult,
  SpawnSourceControlAgent
} from '../source-control-text-generation-types'

type GenerateParams = ResolvedSourceControlAiGenerationParams

export function trimGeneratedCommitMessage(message: string): string {
  return message.replace(/\s+$/, '')
}

// Leaves room for retry plans' extra flags.
const COMMAND_LINE_FIT_HEADROOM = 1_000

/** Argv-delivered prompts must fit the local command line, so shrink only the patch to the largest budget that fits. */
function fitPromptToLocalCommandLine(
  params: GenerateParams,
  target: CommitMessageGenerationTarget,
  build: (diffBudget?: number) => string
): string {
  const prompt = build()
  // The WSL launcher re-wraps argv in a login-shell script, so this plan's size does not bound it; keep the guard's verdict.
  if (
    target.kind !== 'local' ||
    target.wslDistro ||
    (process.platform !== 'win32' && process.platform !== 'linux')
  ) {
    return prompt
  }
  const fits = (candidate: string): boolean => {
    const planned = planCommitMessageGeneration(
      { ...params, backslash: commandBackslashMode(target) },
      candidate
    )
    return !planned.ok || fitsLocalCommandLine(planned.plan, COMMAND_LINE_FIT_HEADROOM)
  }
  if (fits(prompt)) {
    return prompt
  }
  const minimum = build(0)
  if (!fits(minimum)) {
    return prompt
  }
  let best = minimum
  let low = 1
  let high = STAGED_DIFF_BYTE_BUDGET
  while (low <= high) {
    const budget = Math.floor((low + high) / 2)
    const candidate = build(budget)
    if (fits(candidate)) {
      best = candidate
      low = budget + 1
    } else {
      high = budget - 1
    }
  }
  return best
}

/** Fork (BAD-2204): the person is told which files the model did not see. */
const withheldFiles = ({
  withheldSecretFiles
}: Pick<CommitMessageDraftContext, 'withheldSecretFiles'>) =>
  withheldSecretFiles ? { withheldSecretFiles } : {}

export async function generateCommitMessage(input: {
  context: CommitMessageDraftContext
  params: GenerateParams
  target: CommitMessageGenerationTarget
  spawnAgent: SpawnSourceControlAgent
}): Promise<GenerateCommitMessageResult> {
  const { context, params } = input
  // Fork (BAD-2251): no @ in what the model reads names a file, and no $ a skill (BAD-2276).
  const read = forkInertCommitContext(context, params.agentId)
  const prompt = fitPromptToLocalCommandLine(params, input.target, (diffBudget) =>
    params.commandInputTemplate !== undefined
      ? renderSourceControlActionCommandTemplate(params.commandInputTemplate, {
          basePrompt: buildCommitMessagePrompt(read, '', diffBudget),
          branch: read.branch ?? '(detached)',
          stagedFiles: read.stagedSummary,
          stagedPatch:
            diffBudget === undefined
              ? read.stagedPatch
              : truncateDiffForPrompt(read.stagedPatch, diffBudget),
          linkedIssue: formatLinkedIssueTemplateValue(read.linkedIssue)
        })
      : buildCommitMessagePrompt(read, params.customPrompt ?? '', diffBudget)
  )
  const result = await runGenerationRequest({
    ...input,
    prompt,
    operation: 'commit-message'
  })
  if (!result.success) {
    return {
      success: false,
      error: result.error,
      canceled: result.canceled,
      ...textGenerationFailureCodeFields(result)
    }
  }
  try {
    return {
      success: true,
      message: trimGeneratedCommitMessage(
        splitGeneratedCommitMessage(forkWriterAnswer(result.rawOutput, params.agentId)).message
      ),
      agentLabel: result.agentLabel,
      ...withheldFiles(context)
    }
  } catch {
    return {
      success: false,
      ...textGenerationFailure('commitMessageUnparseable')
    }
  }
}

export async function generatePullRequestFields(input: {
  context: PullRequestDraftContext
  params: GenerateParams
  target: CommitMessageGenerationTarget
  spawnAgent: SpawnSourceControlAgent
}): Promise<GeneratePullRequestFieldsResult<GeneratedPullRequestFields>> {
  const { context, params } = input
  // Fork (BAD-2251): no @ in what the model reads names a file, and no $ a skill (BAD-2276).
  const read = forkInertPullRequestContext(context, params.agentId)
  const prompt = fitPromptToLocalCommandLine(params, input.target, (diffBudget) =>
    params.commandInputTemplate !== undefined
      ? renderSourceControlActionCommandTemplate(params.commandInputTemplate, {
          basePrompt: buildPullRequestFieldsPrompt(read, '', diffBudget),
          branch: read.branch ?? '(detached)',
          baseBranch: read.base,
          currentTitle: read.currentTitle,
          currentBody: read.currentBody,
          commitSummary: read.commitSummary,
          changedFiles: read.changeSummary,
          patch:
            diffBudget === undefined ? read.patch : truncateDiffForPrompt(read.patch, diffBudget),
          linkedIssue: formatLinkedIssueTemplateValue(read.linkedIssue)
        })
      : buildPullRequestFieldsPrompt(read, params.customPrompt ?? '', diffBudget)
  )
  const result = await runGenerationRequest({
    ...input,
    prompt,
    operation: 'pull-request-fields'
  })
  if (!result.success) {
    return {
      success: false,
      error: result.error,
      canceled: result.canceled,
      branchChangedByPreparation: context.branchChangedByPreparation,
      ...textGenerationFailureCodeFields(result)
    }
  }
  try {
    return {
      success: true,
      fields: parsePullRequestFieldsOutput(
        forkWriterAnswer(result.rawOutput, params.agentId),
        context,
        params.agentId
      ),
      agentLabel: result.agentLabel,
      branchChangedByPreparation: context.branchChangedByPreparation,
      ...withheldFiles(context)
    }
  } catch {
    return {
      success: false,
      ...textGenerationFailure('pullRequestDetailsUnparseable'),
      branchChangedByPreparation: context.branchChangedByPreparation
    }
  }
}

// Valid JSON may quote a lone closing think tag; strip reasoning only after the original fails parsing.
function parsePullRequestFieldsOutput(
  raw: string,
  context: PullRequestDraftContext,
  agentId: GenerateParams['agentId']
): GeneratedPullRequestFields {
  try {
    return parseGeneratedPullRequestFields(raw, context)
  } catch (error) {
    const answer = isCustomAgentId(agentId) ? stripPrefilledReasoningPreamble(raw) : raw
    if (answer === raw) {
      throw error
    }
    return parseGeneratedPullRequestFields(cleanGeneratedCommitMessage(answer), context)
  }
}

function workspaceTitleFromOutput(raw: string): string {
  const name = sanitizeGeneratedConversationName(raw) ?? ''
  if (!/[\p{L}\p{N}]/u.test(name)) {
    return ''
  }
  // Custom templates may still ask for kebab-case; prefer the raw slug because `name` is clipped.
  const asciiSlug = [raw.trim(), name].find((text) => /^[!-~]+$/.test(text) && /[-_/]/.test(text))
  if (asciiSlug) {
    return humanizeBranchSlug(sanitizeBranchSlug(asciiSlug))
  }
  // CJK has no case or word spaces: '/' or a Latin word touching CJK (utf-8文字) means prose, not a slug.
  const isUnicodeSlug =
    /^[\p{L}\p{M}\p{N}]+(?:[-_]+[\p{L}\p{M}\p{N}]+)+[-_]*$/u.test(name) &&
    !/\p{Lu}|[\p{Ll}\p{N}]\p{Lo}|\p{Lo}[\p{Ll}\p{N}]/u.test(name)
  return isUnicodeSlug
    ? humanizeBranchSlug(name.replace(/_/g, '-'))
    : name.replace(/^\p{Ll}(?!\p{Ll}*\p{Lu})/u, (letter) => letter.toUpperCase())
}

export async function generateBranchName(input: {
  context: BranchNameWorkContext
  params: GenerateParams
  target: CommitMessageGenerationTarget
  spawnAgent: SpawnSourceControlAgent
}): Promise<GenerateBranchNameResult> {
  const { params } = input
  // Fork (BAD-2297): the first message may be an issue's text, and the reply may repeat it.
  const context = forkInertNamingContext(input.context, params.agentId)
  const basePrompt = buildBranchNamePrompt(context)
  const prompt =
    params.commandInputTemplate !== undefined
      ? renderSourceControlActionCommandTemplate(params.commandInputTemplate, {
          basePrompt,
          firstPrompt: context.firstPrompt,
          assistantMessage: context.assistantMessage ?? ''
        })
      : buildBranchNamePrompt(context, params.customPrompt ?? '')
  const result = await runGenerationRequest({
    ...input,
    prompt,
    operation: 'branch-name'
  })
  if (!result.success) {
    return result
  }
  const rawOutput = forkWriterAnswer(result.rawOutput, params.agentId)
  const name = context.titleOnly
    ? workspaceTitleFromOutput(rawOutput)
    : sanitizeBranchSlug(rawOutput)
  return name
    ? { success: true, name, rawOutput, agentLabel: result.agentLabel }
    : {
        success: false,
        ...textGenerationFailure('branchNameEmptyAfterSanitization'),
        failureOutput:
          captureAgentGenerationFailureOutput(
            result.agentLabel ?? params.agentId,
            0,
            result.rawOutput,
            ''
          ) ?? undefined
      }
}
