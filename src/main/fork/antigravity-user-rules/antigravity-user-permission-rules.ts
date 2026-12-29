// FORK.md "The user's deny and ask rules reach Antigravity chats" (BAD-2152): a chat on a home Orca
// owns runs on a settings.json Orca writes, which held only the sign-in, so agy never saw the rules
// in the user's own file. Deny and ask rules are copied; allow rules never are, since Orca's
// permission mode decides what runs unasked.
import { parseJsonWithoutByteOrderMark } from '#shared/text/byte-order-mark'
import { isPlainRecord } from '#shared/validation/plain-record'

export type AgyUserPermissionRules = { permissions?: { deny?: string[]; ask?: string[] } }

/** Every value under `key`: agy, a Go program, matches JSON names in any letter case. */
function fields(record: Record<string, unknown>, key: string): unknown[] {
  return Object.entries(record)
    .filter(([name, value]) => name.toLowerCase() === key && value !== null)
    .map(([, value]) => value)
}

function rules(groups: readonly Record<string, unknown>[], key: string): string[] {
  const lists = groups.flatMap((group) => fields(group, key))
  return lists.flatMap((list) => {
    if (!Array.isArray(list) || !list.every((rule) => typeof rule === 'string')) {
      throw new Error(`permissions.${key} is not a list of rules`)
    }
    return list
  })
}

/** The deny and ask rules in the bytes of a user's settings.json (null: no file). Throws on a file
 *  or a list it cannot read, so a chat never starts without a rule the user wrote. */
export function forkAgyUserPermissionRules(settings: Buffer | null): AgyUserPermissionRules {
  if (!settings) {
    return {}
  }
  const parsed: unknown = parseJsonWithoutByteOrderMark(settings.toString('utf8'))
  if (!isPlainRecord(parsed)) {
    throw new Error('settings.json is not an object')
  }
  const groups = fields(parsed, 'permissions').map((group) => {
    if (!isPlainRecord(group)) {
      throw new Error('permissions is not an object')
    }
    return group
  })
  const deny = rules(groups, 'deny')
  const ask = rules(groups, 'ask')
  return deny.length || ask.length
    ? { permissions: { ...(deny.length ? { deny } : {}), ...(ask.length ? { ask } : {}) } }
    : {}
}
