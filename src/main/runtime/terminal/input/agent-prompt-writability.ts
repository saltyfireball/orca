import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import { assertAgentPromptRequestActive, waitForAgentPromptPromise } from './agent-prompt-signals'
import type {
  RuntimeAgentPromptWriteOptions,
  AgentPromptExpectedBinding
} from './agent-prompt-write-options'
import type { AgentPromptBinding } from './agent-prompt-receipts'
import { shellInFrontRefusal } from '../wait/shell-in-front'

type AgentPromptWritabilityHost = {
  getLifecycleGeneration(ptyId: string): number
  /** Throws once the handle names another terminal. */
  assertHandleTargetsPty(handle: string, ptyId: string): void
  getPty(ptyId: string): RuntimePtyWorktreeRecord | undefined
  isStopRequested(ptyId: string): boolean
  getBinding(handle: string): AgentPromptBinding
  isShellInFront(ptyId: string): Promise<boolean>
}

/** Refuses a prompt once its terminal is no longer the process the caller chose. */
export class AgentPromptWritability {
  constructor(private readonly host: AgentPromptWritabilityHost) {}

  assertGeneration(ptyId: string, expected: number): void {
    if (this.host.getLifecycleGeneration(ptyId) !== expected) {
      throw new Error('terminal_handle_stale')
    }
  }

  assertExpectedBinding(handle: string, expected: AgentPromptExpectedBinding | undefined): void {
    if (!expected) {
      return
    }
    const current = this.host.getBinding(handle)
    if (
      current.ptyId !== expected.ptyId ||
      current.processIncarnation !== expected.processIncarnation
    ) {
      throw new Error('terminal_handle_stale')
    }
  }

  createGuard(
    handle: string,
    ptyId: string,
    generation: number,
    incarnationId: string | null | undefined,
    options: Pick<RuntimeAgentPromptWriteOptions, 'expectedBinding' | 'beforeWrite'>
  ): {
    assertWritable: (signal: AbortSignal) => void
    beforeWrite: (signal: AbortSignal) => Promise<void>
  } {
    const assertWritable = (signal: AbortSignal): void => {
      assertAgentPromptRequestActive(signal)
      this.assertGeneration(ptyId, generation)
      this.host.assertHandleTargetsPty(handle, ptyId)
      if (incarnationId != null && this.host.getPty(ptyId)?.incarnationId !== incarnationId) {
        throw new Error('terminal_handle_stale')
      }
      this.assertExpectedBinding(handle, options.expectedBinding)
      if (this.host.isStopRequested(ptyId)) {
        throw new Error('terminal_not_writable')
      }
    }
    const beforeWrite = async (signal: AbortSignal): Promise<void> => {
      assertWritable(signal)
      await waitForAgentPromptPromise(
        Promise.resolve().then(async () => {
          assertWritable(signal)
          await options.beforeWrite?.(ptyId)
          // Fork (BAD-2348): last, so a launch's own guard still names its refusal.
          if (await this.host.isShellInFront(ptyId)) {
            throw shellInFrontRefusal(handle)
          }
        }),
        signal
      )
      assertWritable(signal)
    }
    return { assertWritable, beforeWrite }
  }
}
