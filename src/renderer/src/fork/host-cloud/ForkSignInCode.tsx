// The code a server sign-in shows on its approval page, set off where it is shown on this computer
// (BAD-1949, FORK.md "The server sign-in code where the person is"). The page asks the person to
// match it, so it reads as a code at a glance rather than a word in a muted sentence.
import React from 'react'

/** The sentence with its code drawn as a code (after it, if the sentence leaves it out). */
export function ForkSignInCode({ text, code }: { text: string; code: string }): React.JSX.Element {
  if (!code) {
    return <>{text}</>
  }
  if (!text.includes(code)) {
    return (
      <>
        {text} <SignInCode code={code} />
      </>
    )
  }
  // The sentences name it once; a second copy stays text.
  const at = text.indexOf(code)
  return (
    <>
      {text.slice(0, at)}
      <SignInCode code={code} />
      {text.slice(at + code.length)}
    </>
  )
}

function SignInCode({ code }: { code: string }): React.JSX.Element {
  return (
    <code
      data-sign-in-code=""
      className="rounded bg-muted px-1.5 py-0.5 font-mono text-sm font-semibold tracking-wider text-foreground"
    >
      {code}
    </code>
  )
}
