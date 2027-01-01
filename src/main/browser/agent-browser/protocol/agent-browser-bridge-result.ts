import { classifyErrorCode } from '../helper-process/agent-browser-command-errors'
import { DEAD_PAGE_REF_MESSAGE } from '../../cdp/transport/dead-page-ref'
import { sliceAtCodeUnitLimit } from '#shared/text/surrogate-safe-text-slice'
import {
  parseAgentBrowserJsonOutput,
  UnreadableAgentBrowserReply,
  type OnBrowserLaunch,
  type AgentBrowserEnvelope
} from './agent-browser-batch-command'

export function translateResult(
  stdout: string,
  options?: { cliArgv?: boolean },
  onLaunch?: OnBrowserLaunch
): { ok: true; result: unknown } | { ok: false; error: { code: string; message: string } } {
  let parsed: AgentBrowserEnvelope
  try {
    parsed = parseAgentBrowserJsonOutput(stdout, options, onLaunch)
  } catch {
    throw new UnreadableAgentBrowserReply(
      `Unexpected output from agent-browser: ${sliceAtCodeUnitLimit(stdout, 1000)}`
    )
  }
  if (parsed.success) {
    return { ok: true, result: parsed.data }
  }
  const message = (parsed.error ?? 'Unknown browser error').replace(
    `CDP error (Accessibility.getFullAXTree): ${DEAD_PAGE_REF_MESSAGE}`,
    DEAD_PAGE_REF_MESSAGE
  )
  return {
    ok: false,
    error: {
      code: classifyErrorCode(message),
      message
    }
  }
}
