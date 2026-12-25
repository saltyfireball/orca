// Fork hook for runtime-rpc-mobile-devices.ts, which sits at max-lines: two of its upstream
// imports come through here with the fork's (BAD-1640).
export { settleRemovedPairedClient } from '../../runtime/orchestration/federation/client-asks/client-ask-queue'
export { sharedHostPhoneGrants } from '../../bots/shared-with-me/runtime-environment-shared-hosts'
export { forkForgetRemovedDeviceBotHomes } from './worker-archive-parent-bot'
