// Fork (BAD-1471, v1.4.313 merge): upstream's session party reader, passed on to
// bot-chat-tree-base.ts in one import line, so that file stays within max-lines with the fork's
// `asked` field on each chat.
export {
  readSessionParties,
  type SessionPartyReader
} from '../../runtime/orchestration/addressing/session-party-reader'
