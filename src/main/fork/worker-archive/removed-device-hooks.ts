// Fork hook for runtime-rpc-mobile-devices.ts, which sits at max-lines: its upstream import comes
// through here with the fork's (BAD-1640).
export { settleRemovedPairedClient } from '../../runtime/orchestration/federation/client-asks/client-ask-queue'
export { forkForgetRemovedDeviceBotHomes } from './worker-archive-parent-bot'
