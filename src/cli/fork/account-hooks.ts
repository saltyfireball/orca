// Fork hooks for the CLI's `account` handlers (FORK.md, BAD-906 token accounts, BAD-939 server
// account forms). That upstream file sits at max-lines, so they come through one namespace import
// (BAD-1640).
export {
  addClaudeTokenAccountFromCli,
  checkClaudeTokenAccountsFromCli,
  isClaudeTokenAccountAdd
} from './claude-token-account-handlers'
export { accountFormActsOnServer } from './server-account-routing'
