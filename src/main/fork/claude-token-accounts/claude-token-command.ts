// BAD-906: run the command a token account names and return what it prints as the value. The value
// goes to the caller and nowhere else: not to a log, an error message or a saved setting.
import { runProcess } from '@orca/process-host'
import type { ProcessResult } from '@orca/process-host/process-spec'

const COMMAND_TIMEOUT_MS = 20_000
const MAX_OUTPUT_BYTES = 16 * 1024
const MAX_DETAIL_CHARS = 200

export type ClaudeTokenCommandResult = { ok: true; value: string } | { ok: false; message: string }

// A secret a failing command echoes on stderr was never seen on stdout, so any long run of token
// characters is hidden along with the known value.
const TOKEN_LIKE_RUN = /[A-Za-z0-9_\-.~+/=]{16,}/g

/** `detail` is text a failing command printed; nothing that looks like a value is shown. */
function failure(reason: string, detail: string, value: string): ClaudeTokenCommandResult {
  const cleaned = (value ? detail.split(value).join('[hidden]') : detail)
    .replace(TOKEN_LIKE_RUN, '[hidden]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_DETAIL_CHARS)
  return { ok: false, message: cleaned ? `${reason}: ${cleaned}` : reason }
}

function shellInvocation(command: string): { program: string; args: string[] } {
  return process.platform === 'win32'
    ? { program: process.env.ComSpec || 'cmd.exe', args: ['/d', '/s', '/c', command] }
    : { program: '/bin/sh', args: ['-c', command] }
}

/**
 * Runs `command` in the user's shell environment (so tools on their PATH answer) and trims stdout.
 * `allowJsonObject`: a value that is one JSON object may hold spaces and line breaks (BAD-1387's
 * OAuth client credentials); any other value is still one word.
 */
export function runClaudeTokenCommand(
  command: string,
  env: NodeJS.ProcessEnv = process.env,
  options: { allowJsonObject?: boolean } = {}
): Promise<ClaudeTokenCommandResult> {
  const { program, args } = shellInvocation(command)
  return runProcess({
    program,
    args,
    env,
    timeoutMs: COMMAND_TIMEOUT_MS,
    maxOutputBytes: MAX_OUTPUT_BYTES,
    killOnOutputLimit: true
  }).then(
    (result) => readCommandResult(result, options),
    () => failure('The command exited with an error', '', '')
  )
}

function readCommandResult(
  result: ProcessResult,
  options: { allowJsonObject?: boolean }
): ClaudeTokenCommandResult {
  const value = result.stdout.trim()
  if (result.timedOut || result.outputTruncated) {
    return failure(
      `The command did not answer within ${COMMAND_TIMEOUT_MS / 1000} seconds`,
      result.stderr,
      value
    )
  }
  if (result.code !== 0 || result.signal) {
    const code = typeof result.code === 'number' ? ` (code ${result.code})` : ''
    return failure(`The command exited with an error${code}`, result.stderr, value)
  }
  if (!value) {
    return { ok: false, message: 'The command printed nothing' }
  }
  const jsonObject = options.allowJsonObject === true && value.startsWith('{')
  if (!jsonObject && /\s/.test(value)) {
    return { ok: false, message: 'The command printed more than one value' }
  }
  return { ok: true, value }
}
