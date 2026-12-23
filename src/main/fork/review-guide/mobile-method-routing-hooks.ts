// Fork hook for runtime-rpc-mobile-method-routing.ts, which sits at max-lines: its upstream import
// comes through here with the fork's (BAD-1640).
export { DEFAULT_SCOPE_HOST_METHODS } from '../../runtime/rpc/server/runtime-rpc-mobile-tracker-methods'
export { FORK_REVIEW_GUIDE_RPC_METHODS } from '../../../shared/fork/review-guide-wire'
