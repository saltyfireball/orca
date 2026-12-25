// BAD-1949: a server's sign-in wait in the Share dialog's footer, its code on a row of its own (the
// footer's layout; Sign in on the server leaves the button's place while it waits).
import { defineFixture } from '../../component-fixtures/component-fixture'
import { Button } from '../../components/ui/button'
import { SignInWaiting } from '../../components/bots/connectors/BotConnectorsHostNotice'
import { toRuntimeExecutionHostId } from '../../../../shared/execution-host/execution-host'

const WAITING = {
  phase: 'waiting' as const,
  prompt: {
    kind: 'approve-in-browser' as const,
    verificationUrl: 'https://login.blackfish.example/server-sign-in?code=WXYZ-4821',
    userCode: 'WXYZ-4821',
    machineLabel: 'build-box',
    expiresAt: 1796839200000
  }
}

export const shareFooterWaiting = defineFixture({
  width: 560,
  render: () => (
    <div className="rounded-lg border border-border bg-background">
      <div className="mt-5 flex flex-wrap items-center gap-2 border-t border-border px-6 py-4">
        <div className="basis-full text-xs">
          <SignInWaiting
            hostId={toRuntimeExecutionHostId('env-1')}
            view={WAITING}
            firstSignIn
            host="build-box"
          />
        </div>
        <span className="min-w-0 grow basis-[max-content] text-xs leading-4 text-muted-foreground">
          Anyone with the link can make a copy.
        </span>
        <div className="ml-auto flex shrink-0 items-center gap-2">
          <Button type="button" variant="outline">
            Cancel
          </Button>
        </div>
      </div>
    </div>
  )
})
