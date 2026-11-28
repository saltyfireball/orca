import { nativeChatModelSearchMatcher, nativeChatModelSearchText } from './native-chat-model-search'

const TYPED_MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:/@[\]-]{0,199}$/

/** BAD-964: a model search no listed row matches, offered as a model id to use as typed; the agent checks it when it runs. */
export function typedModelId(query: string, rows: readonly (readonly string[])[]): string | null {
  const id = query.trim()
  const matches = nativeChatModelSearchMatcher(id)
  if (!matches || !TYPED_MODEL_ID.test(id)) {
    return null
  }
  return rows.some((fields) => fields[0] === id || matches(nativeChatModelSearchText(fields)))
    ? null
    : id
}
