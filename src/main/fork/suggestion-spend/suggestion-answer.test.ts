// BAD-2109: the token counts in what Claude Code and Codex print for a suggestion.
import { expect, it } from 'vitest'
import { readSuggestionAnswer } from './suggestion-answer'

it("reads Claude Code's result per model, its one-hour cache writes included", () => {
  const output = JSON.stringify({
    type: 'result',
    is_error: false,
    result: 'run the tests',
    usage: { cache_creation: { ephemeral_1h_input_tokens: 300 } },
    modelUsage: {
      'claude-haiku-4-5': {
        inputTokens: 10,
        outputTokens: 20,
        cacheReadInputTokens: 500,
        cacheCreationInputTokens: 400
      }
    }
  })
  expect(readSuggestionAnswer('claude', 'haiku', output)).toEqual({
    text: 'run the tests',
    usage: [
      {
        model: 'claude-haiku-4-5',
        tokens: {
          inputTokens: 10,
          outputTokens: 20,
          cacheReadTokens: 500,
          cacheWriteTokens: 400,
          cacheWrite1hTokens: 300
        }
      }
    ]
  })
})

it("reads Codex's events, cached tokens taken out of input, and gives no text without an answer", () => {
  const turn = JSON.stringify({
    type: 'turn.completed',
    usage: { input_tokens: 25119, cached_input_tokens: 9984, output_tokens: 5 }
  })
  const answer = readSuggestionAnswer('codex', 'gpt-5', `{"type":"turn.started"}\n${turn}`)
  expect(answer.text).toBeNull()
  expect(answer.usage).toEqual([
    {
      model: 'gpt-5',
      tokens: {
        inputTokens: 15135,
        outputTokens: 5,
        cacheReadTokens: 9984,
        cacheWriteTokens: 0,
        cacheWrite1hTokens: 0
      }
    }
  ])
})
