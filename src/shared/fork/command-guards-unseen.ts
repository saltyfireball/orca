// Command guards (FORK.md, BAD-2282): a program named by a variable whose value the command does not
// show (`$TOOL ...`). Most are ordinary scripts, so it runs, unless the words after it say what they do
// whichever program it is: `push --force`, `worktree rm`, or `-rf` with a path outside. Pure.

/** A command word that is one variable or substitution and nothing else. */
const UNSEEN = /^(?:\$(?:\w+|[@*]|\{[\s\S]*\}|\([\s\S]*\))|`[\s\S]*`)$/
export const isUnseenProgram = (word: string): boolean => UNSEEN.test(word)

/** Both a recursive and a force option, in rm's own letters (ffmpeg's `-framerate` is neither); one
 *  alone is many programs' own. */
export function deletesByForce(args: readonly string[]): boolean {
  const has = (letter: RegExp, long: string): boolean =>
    args.some((arg) => arg === long || (/^-[dfiIrRvx]+$/.test(arg) && letter.test(arg)))
  return has(/[rR]/, '--recursive') && has(/f/, '--force')
}
