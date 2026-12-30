/** The environment variable the owner token commands read (BAD-737). Alone in its file, so the launch
 *  environment code that takes it out of every agent loads nothing else of the token's. */
export const FORK_OWNER_TOKEN_ENV = 'ORCA_OWNER_TOKEN'
