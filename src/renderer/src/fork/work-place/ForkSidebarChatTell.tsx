// BAD-1471 (FORK.md "Where work happens"): chats that share one title (a service's generated one, say)
// each show what tells them apart beside it: the card they are about, else their last ask.
export function ForkSidebarChatTell({ tell }: { tell: string }): React.JSX.Element {
  return (
    <span
      data-fork-chat-tell=""
      title={tell}
      className="min-w-0 flex-1 truncate text-muted-foreground"
    >
      {tell}
    </span>
  )
}
