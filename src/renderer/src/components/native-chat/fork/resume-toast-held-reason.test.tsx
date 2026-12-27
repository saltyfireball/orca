// @vitest-environment happy-dom
// BAD-799: a terminal worker Pause all held at restart says why in the restart toast's reason line.
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { NativeChatResumeToastList } from '../../native-chat-recovery/toast/NativeChatResumeToastList'

afterEach(cleanup)

it("shows the host's held reason as the offered worker's reason line", () => {
  const heldReason = 'Paused by pause-all at restart: `orca resume-all` resumes it.'
  render(
    <NativeChatResumeToastList
      rows={[
        {
          state: 'needs-you',
          candidate: {
            sessionId: 'ctx_example',
            workspaceId: 'repo::/work/app',
            agent: 'codex',
            trigger: 'crash',
            latestPrompt: 'Build the parser.',
            recordedAt: 1,
            surface: 'terminal',
            activity: { state: 'working', prompts: [], tasks: [] },
            heldReason
          }
        }
      ]}
      rowName={() => 'Build the parser.'}
      onOpen={() => {}}
    />
  )
  expect(screen.getByText(heldReason).getAttribute('title')).toBe(heldReason)
})
