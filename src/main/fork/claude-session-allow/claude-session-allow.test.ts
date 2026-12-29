// BAD-2172: "Allow for this session" through the real prompt registry, permission callback and
// answer path; each case reads the reply Claude gets. Fails when the mode suggestion is sent as is.
import { describe, expect, it } from 'vitest'
import type { PermissionUpdate } from '@anthropic-ai/claude-agent-sdk'
import { answerClaudeStructuredPrompt } from '../../claude/structured/journal/claude-structured-prompt-ownership'
import type { ClaudeSession } from '../../claude/structured/claude-structured-session-state'
import { ClaudePromptRegistry } from '../../claude/structured/permissions/claude-prompt-registry'
import { buildClaudePermissionCallbacks } from '../../claude/structured/permissions/claude-structured-inbound-control'
import { createStructuredAgentSessionOptionState } from '#shared/agent-session/options/structured-agent-session-options'
import { structuredAgentSessionPermissionDescriptor } from '#shared/agent-session/options/permissions/structured-agent-session-permission-option'

// What Claude Code 2.1.356 suggests for an edit, and beside a rule and a folder for a command.
const MODE: PermissionUpdate = { type: 'setMode', mode: 'acceptEdits', destination: 'session' }
const RULE: PermissionUpdate = {
  type: 'addRules',
  rules: [{ toolName: 'Bash', ruleContent: 'touch a.txt' }],
  behavior: 'allow',
  destination: 'localSettings'
}
const FOLDER: PermissionUpdate = {
  type: 'addDirectories',
  directories: ['/work'],
  destination: 'session'
}

async function allowForSession(
  running: string | undefined,
  suggestions: PermissionUpdate[],
  launched = 'default'
): Promise<unknown> {
  const prompts = new ClaudePromptRegistry()
  const { canUseTool } = buildClaudePermissionCallbacks({
    sessionId: 's',
    prompts,
    readOnly: null,
    fullAccessAt: () => false,
    emit: (event) => {
      if (event.type === 'prompt') {
        prompts.bindJournalItemId('item', event.prompt.promptKey)
      }
    }
  })
  const reply = canUseTool(
    'Write',
    { file_path: '/work/a.txt', content: 'x' },
    {
      signal: new AbortController().signal,
      requestId: 'r',
      toolUseID: 't',
      suggestions
    }
  )
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fields answering a prompt reads.
  const session = {
    fence: 1,
    acquisitionGeneration: 'g',
    prompts,
    reportedOptions: { reportedPermissionMode: running },
    launchIntent: { permissionMode: launched }
  } as unknown as ClaudeSession
  await answerClaudeStructuredPrompt({
    request: {
      sessionId: 's',
      fence: 1,
      itemId: 'item',
      kind: 'approval',
      response: { kind: 'option', optionId: 'allowForSession' },
      commit: async () => {}
    },
    sessions: new Map([['s', session]])
  })
  const answered = await reply
  return answered?.behavior === 'allow' ? (answered.updatedPermissions ?? []) : answered
}

describe('Allow for this session and the permission mode (BAD-2172)', () => {
  it('never moves a chat Claude runs in Auto, Full access or Plan, and keeps its rules', async () => {
    for (const running of ['auto', 'full-access', 'plan']) {
      expect(await allowForSession(running, [RULE, FOLDER, MODE])).toEqual([
        { ...RULE, destination: 'session' },
        FOLDER
      ])
    }
    expect(await allowForSession(undefined, [MODE], 'auto')).toEqual([])
  })

  it('moves an Ask chat to Accept edits, never wider', async () => {
    expect(await allowForSession('ask', [RULE, FOLDER, MODE])).toEqual([
      { ...RULE, destination: 'session' },
      FOLDER,
      MODE
    ])
    expect(await allowForSession(undefined, [MODE])).toEqual([MODE])
    expect(await allowForSession('ask', [{ ...MODE, mode: 'bypassPermissions' }])).toEqual([])
  })

  it('shows Accept edits in an Ask chat only while the agent took Ask and reports it', () => {
    const shown = (saved: string, running: string, reported: string | undefined) => {
      const descriptor = structuredAgentSessionPermissionDescriptor({
        record: createStructuredAgentSessionOptionState('claude').record,
        permissionMode: saved,
        runningPermissionMode: running,
        reportedPermissionMode: reported
      })
      return descriptor?.kind.type === 'select'
        ? [descriptor.kind.currentValue, descriptor.description, descriptor.activeValue]
        : null
    }
    expect(shown('ask', 'ask', 'accept-edits')).toEqual(['accept-edits', 'Accept edits', undefined])
    expect(shown('ask', 'ask', 'ask')).toEqual(['ask', 'Ask for approval', undefined])
    // Ask picked in an Accept edits chat whose agent takes it with the next message.
    expect(shown('ask', 'accept-edits', 'accept-edits')).toEqual([
      'ask',
      'Ask for approval',
      'accept-edits'
    ])
    expect(shown('auto', 'auto', 'accept-edits')?.[0]).toBe('auto')
  })
})
