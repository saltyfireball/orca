// BAD-2125 (FORK.md "Program Resume (OSC 7577)"): programs that run a file or a task the project
// names (a script, a Makefile, a package.json). A yes covers the program's own file and its
// arguments, not what those files hold, so a yes for one of these is never remembered.
import { basename } from 'node:path'
import { RUNNER_OPTIONS } from '../../../shared/fork/command-guards-runner-options'
import { WRAPPER_OPTIONS } from '../../../shared/fork/command-guards-wrapper-options'

const RUNNERS = new Set(
  [
    // Programs the command guards read through to the command behind them.
    Object.keys(RUNNER_OPTIONS),
    Object.keys(WRAPPER_OPTIONS),
    // Python
    'uv uvx pipx poetry pdm hatch rye pipenv conda mamba micromamba pixi tox nox',
    'ipython jython micropython invoke inv fab doit scons snakemake pytest ansible-playbook',
    // JavaScript
    'npm npx pnpm pnpx yarn yarnpkg bun bunx deno node nodejs corepack tsx ts-node ts-node-esm',
    'ts-node-script esno jiti babel-node vite-node zx nodemon pm2 volta fnm qjs electron',
    'turbo nx lerna gulp grunt jake',
    // Build and task files
    'make gmake bmake mingw32-make nmake just task go-task rake mage ninja samu cmake meson xmake',
    'bazel bazelisk buck buck2 pants please plz mise asdf dagger earthly tilt skaffold',
    'awk gawk mawk nawk goawk sed gsed m4',
    // JVM and .NET
    'java javaw jshell jbang kotlin kotlinc scala scala-cli groovy clojure clj lein bb jruby',
    'ant mvn mvnw mvnd gradle gradlew sbt mill dotnet mono csi fsi pwsh powershell',
    // Compiled languages' run commands
    'go gore cargo rustup rust-script swift crystal nim nimble dart flutter zig runghc',
    'runhaskell ghci stack cabal ocaml dune opam tcc',
    // Other interpreters
    'ruby irb erb bundle bundler gem rails rbenv rvm perl raku php composer artisan lua luajit luau',
    'elixir iex mix erl escript rscript r julia octave guile racket sbcl clisp scheme chicken janet',
    'tclsh wish expect osascript gnuplot nu elvish xonsh ash rbash yash posh osh ysh',
    // Process files, containers and environments that start a command or a file for you
    'foreman overmind hivemind honcho procs watchexec entr hyperfine direnv dotenv dotenvx',
    'docker docker-compose podman podman-compose nerdctl compose vagrant',
    'nix nix-shell nix-run devbox devenv flox guix gdb lldb valgrind perf tini dumb-init gosu',
    'su-exec chronic'
  ].flatMap((names) => (typeof names === 'string' ? names.split(' ') : names))
)

const WINDOWS_EXTENSION = /\.(?:exe|cmd|bat|com|ps1)$/
/** `python3.12`, `make-4.4`, `go1.22`, `python3.13t`. */
const VERSION_SUFFIX = /[-_.@]?v?\d+(?:\.\d+)*[a-z]?$/

/** The names a program goes by: its file name without a Windows extension, and without a version.
 *  Lower case, since macOS runs `Make` as make. */
export function programResumeNames(executable: string): string[] {
  const name = basename(executable).toLowerCase().replace(WINDOWS_EXTENSION, '')
  return [name, name.replace(VERSION_SUFFIX, '')]
}

export function isProgramResumeRunner(executable: string): boolean {
  return programResumeNames(executable).some((name) => RUNNERS.has(name))
}
