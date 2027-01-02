# AGENTS.md

For agents working on the Nomen compiler, its library and its tools.

> **Writing a program _in_ Nomen?** Read [`NOMEN_AGENTS.md`](./NOMEN_AGENTS.md) instead: the commands, the language's rules and a
> short spec. `nomen init <name>` copies it into new projects as `AGENTS.md`. The compiler is written in Nomen, so read it before
> you change the compiler too, and [`compiler/GOTCHAS.md`](./compiler/GOTCHAS.md).

The language is described in [SPEC.md](./SPEC.md), and its memory model in [docs/MEMORY.md](./docs/MEMORY.md).

## What is where

| Folder         | What it has                                                                                                |
| -------------- | ---------------------------------------------------------------------------------------------------------- |
| `compiler/`    | The compiler, in Nomen, with its tests. [Its README](./compiler/README.md) says how it works, file by file |
| `core/System/` | The System library                                                                                         |
| `core/docs/`   | The library's reference, made by `nomen docs`: never edit it by hand                                       |
| `bench/`       | Benchmarks against other languages ([README](./bench/README.md))                                           |
| `tree-sitter/` | The grammar for editors                                                                                    |
| `vscode/`      | The VS Code extension                                                                                      |
| `site/`        | nomenlang.dev                                                                                              |
| `docs/`        | The CLI's reference and other guides. Many are older designs, which say so at the top                      |

## Commands

```bash
npm run build              # the compiler (compiler/build/nomen) and the library it gives to programs
npm test                   # every test
npm test -- -f list        # those with `list` in the name of their file or test
npm run check              # format, lint and types of everything that isn't Nomen
npm run format             # the same, and put right what it can (never Prettier)
compiler/build/nomen run --in x.nm
```

- `npm run build` takes about ten seconds, or two if the library didn't change. It makes the compiler with an earlier one, then
  makes it again with itself and compares, so a change that breaks the compiler stops there, and the last one that worked is kept.
- While you work on `compiler/src`, `compiler/dev/quick.sh` builds only the compiler, in half a second. Run `npm run build` after a
  change to `core/` or `compiler/library/`, and before you commit.
- `compiler/build/nomen format --in compiler/src` formats the sources (`compiler/dev/all.sh` does both).
- If nothing builds, `rm -rf compiler/build` and start again: `first.mjs.br` needs only Node and `clang`.

## Tests

The tests are Nomen: `compiler/test/**/*.test.nm`, run by `nomen test`. All 9,800 take about half a minute, so run them all before
each commit, and the ones for what you change (`-f`) as you go. There is no lock to take.

- Most have a program in a string, with `t.expect_output`, `t.expect_error(source, message, line)`, `t.expect_warning` or
  `t.expect_compiles`. A test whose own body is the program can call it and then `t.expect_output(…)`.
- Put a new test in the file for its feature, or in `test/right` for something that went wrong, `test/unsafe` for a program that has
  to be rejected, or `test/commands` for the commands and the language server.
- A failing test is either a bug in the compiler or a rule that changed on purpose. If it is the rule, add it to
  [`compiler/RULE_CHANGES.md`](./compiler/RULE_CHANGES.md), and to `SPEC.md` if it describes it.
- Don't build the compiler or edit `core/` while a test run uses it.

`compiler/dev/` has more checks, which aren't part of `npm test`. Run the one for what you changed:

| Changed                                               | Run                                                    |
| ----------------------------------------------------- | ------------------------------------------------------ |
| What is proved: constraints, bounds, narrowing, loops | `npm run fuzz:prover -- --minutes 1`                   |
| Generated code, moves, what is freed                  | `compiler/dev/bench.sh`, `bench/leakcheck.sh`          |
| The same, with random programs                        | `python3 compiler/dev/release_fuzz.py --kind made`     |
| What makes `--release` faster (`regs.nm`, `lift.nm`)  | `npm test -- --release`, `compiler/dev/self.sh`        |
| The same, with random programs                        | `python3 compiler/dev/release_fuzz.py --kind twos`     |
| `System::Controls`, `library/controls.m`              | `node compiler/dev/gui.mjs`                            |
| The parser, error messages                            | `python3 compiler/dev/halves.py --seconds 60 --seed 1` |
| Errors and warnings                                   | `python3 compiler/dev/codes.py`                        |
| `SPEC.md`, `README.md`, `NOMEN_AGENTS.md`             | `node compiler/dev/fences.mjs`                         |
| `BigInt.nm`'s kernels                                 | `node compiler/dev/kernels.mjs`                        |
| The Linux output                                      | `compiler/dev/linux_tests.sh` (needs the Lima machine) |

- The other ways to compile have to agree: `npm test -- --arch c` and `npm test -- --arch js`, when you change `cwrite.nm`,
  `wasm.nm` or what comes before them.
- **The checker must never accept a program that reads bad memory.** There is no check at run time behind `.at()` or a borrow. When
  you add a fact that the prover can use, teach `compiler/dev/fuzz/generate.ts` to write it, nearly right and wrong.
- **Never turn a compile-time check into a run-time one.** What can't be proved is an error.
- Before a release, [`compiler/RELEASING.md`](./compiler/RELEASING.md) lists everything to run.

### Don't overload the machine

Other sessions and the user share this computer.

- At most one heavy job at a time (a test run, a fuzzer, a benchmark), and at most 6 processes in a loop of your own. Never start one
  per file with `&`: use `printf '%s\0' *.nm | xargs -0 -P 6 -n 1 <command>`.
- Run `uptime` before a heavy job. If the load is far above the number of cores, wait.
- When you stop a job, check that its processes are gone.

## Changing the compiler

- **Keep it fast.** It compiles itself in under half a second, and most programs in a few milliseconds. It makes one pass over each
  function and keeps no tree of the program. Don't add another pass over everything, or a table that grows with the program when one
  for the function would do. `--times` shows where the time goes.
- **Every diagnostic has a code** in `compiler/codes.txt`. The CLI and the editor link it to `https://nomenlang.dev/errors#<code>`.
  Use the code of the error that yours is a form of, or add one. Never rename or reuse one that was released. Lines that start with
  `-` were released and are no longer given.
- **Messages state facts.** Say what is wrong and how to write it, in the words of the program. Don't guess at names ("did you
  mean").
- The checker, the formatter, `nomen docs` and the language server all use the same parser. A change of syntax is a change to
  `parse.nm` and `format.nm`, and to `tree-sitter/grammar.js`.
- Names of functions are global across `compiler/src`. Comments say what a reader can't see in the code.
- Runtime functions that generated code calls are declared in `core/System/Fast.nm` and named in `compile` in `main.nm`. Their C is in
  `compiler/library/`. The library itself has no `#raw` and no C: only the controls are Objective-C (`library/controls.m`).
- Something that could be better but isn't part of the task goes in [`FOLLOWUP.md`](./FOLLOWUP.md): what you saw, where, and the
  program that shows it. What cost you time in Nomen goes in `compiler/GOTCHAS.md`.

### Changing the library

- A part of `core/` that can't be shown to be right has to be in `compiler/library/unproven.txt`, with why it is right.
  `python3 compiler/dev/library.py` compares, so run it after a change to the library.
- After a change to a public name or its comment, run `nomen docs` again: `cd core && ../compiler/build/nomen docs`.
- Code for one target is selected with `#if META.arch == "js" { … }` or `#switch`, in preference to copies of whole files (SPEC,
  "Compile-Time Conditionals").

### Changing the documents

`node compiler/dev/fences.mjs` compiles every example in `SPEC.md`, `README.md` and `NOMEN_AGENTS.md`, and checks that one that says it
is an error is, so an example there needs no test of its own. A document that says what the language does now must agree with the
compiler: `SPEC.md`, `README.md`, `NOMEN_AGENTS.md`, `docs/MEMORY.md`, `docs/CLI.md`, `docs/UPGRADING.md`.

### Changing the grammar

`npm test` checks that `tree-sitter/` agrees with the language. After a change to `grammar.js`, run
`cd tree-sitter && npx tree-sitter generate`, commit `src/`, and add a case to `test/corpus/`. Every `.nm` file under `core/`,
`demos/`, `bench/` and `compiler/`, and every example in the documents, has to parse (`npm run parse-all` in `tree-sitter/` lists
those that don't).

## Writing Nomen

- Nomen does **not** support `else if`. When writing Nomen code, use a `switch`
  instead of `"else if"` or an `"else { if { ... } }"` chain. Nested `else`
  blocks containing another `if` (`else { if … { } }`) are also forbidden —
  pull the inner condition out into its own top-level `if` (when the
  conditions are independent) or fold the whole chain into a single `switch`.
- **This applies to ALL Nomen in the repo — not just `.nm` files**: doc
  examples, the programs in tests, demo programs, and template strings embedded in site/CLI code. Nomen inside a
  string literal is still Nomen code.
- Prefer inferred types. Don't spell out a type the initializer already says:
  write `const p = Point(2, 3)`, not `const Point p = Point(2, 3)`, and
  `var x = 5`, not `var int x = 5`. Annotate only when inference would be
  wrong or the annotation is load-bearing: no initializer, a nullable (where
  `null` infers nothing), a wider type like `int16`, fixed-length arrays, or
  a `pub` API signature. nomen check warns on the redundant ones; nomen
  format removes them. The full directive is in
  [`NOMEN_AGENTS.md`](./NOMEN_AGENTS.md) ("Prefer implicit types").

## Releases

Releases are managed with [bumpy](https://github.com/dmno-dev/bumpy/). Two
packages are released: `nomen-lang` (the CLI, in `compiler/npm/`, published to npm) and `nomen`
(the VSCode extension in `vscode/`, published to the marketplace).

- Create a bump file as part of any PR that changes a released package:
  `pnpm exec bumpy add` (non-interactive: `pnpm exec bumpy add --packages "nomen-lang:patch" --message "..."`)
- **Bump both packages together.** The extension is the companion front-end
  to the CLI and the System library — its Run/Audit/completions drive the
  installed `nomen` CLI and resolve `core/` from the workspace — so any
  change to the compiler or the library should bump `nomen` alongside
  `nomen-lang`. List both in the same bump file, mirroring the level:
  `pnpm exec bumpy add --packages "nomen-lang:minor,nomen:minor" --message
  "..."`. This keeps "which extension goes with which compiler/library" a
  non-question and makes every marketplace release carry the current
  language surface.
- Bump levels: `patch` / `minor` / `major`. For changes that touch a released
  package but shouldn't trigger a release (e.g. dev tooling), create an empty
  bump file: `pnpm exec bumpy add --empty`. Docs-only changes (like edits to
  this file) need no bump at all.
- CI posts a release-plan comment on PRs and keeps a "Versioned release" PR up
  to date; merging that PR publishes both packages and creates git tags +
  GitHub releases.

## Style

- **Never run Prettier.** There is no configuration for it here, and it rewrites whole files. `vp check` checks what isn't Nomen and
  `vp check --fix` formats it; `nomen format` formats Nomen. Both use tabs and lines of 100 characters.
- TypeScript, in the scripts, the site and the extension: strict, with types on parameters and results, `import type` for types, and
  `snake_case` functions.

### Git commits

- Subject only: **< 50 characters**, starting with a type prefix (`Fix:` or `Feat:`, e.g. `!Fix:` for breaking changes)
- No commit body/description

### Bump files

- User-facing changes get a bump file in `.bumpy/` (see its README), added in
  the same commit as the change (`pnpm bump:add`, or by hand)
- The body is a **one-line** summary with the `Fix:`/`Feat:` prefix as the
  commit's subject line and no longer than 100 characters
- Breaking changes: prefix the commit subject with `!` (`!Fix: ...`) and add a
  `BREAKING:` line to the bump file describing what breaks and what to use
  instead
- Longer context belongs in commit discussions, docs, or `FOLLOWUP.md`, not
  the bump file
- **Write for users of the last release.** Bump files become the changelog, so
  only add one for a change someone on the last released version would
  notice. Before creating one, check whether the thing you're changing has
  been released (`git describe --tags --abbrev=0` gives the last tag;
  `git log <tag>..` or `git show <tag>:<file>` shows whether it existed then):
  - A fix for a bug introduced since the last release gets **no** bump file.
  - A change to a feature that hasn't been released yet doesn't get its own
    bump file either: if it changes what the feature does, edit that
    feature's existing bump file in `.bumpy/` (same commit) so it describes
    the feature as it now stands.
  - Look in `.bumpy/` for a pending bump file about the same feature before
    adding a new one, and extend that file instead of adding a second.

# Using Vite+, the Unified Toolchain for the Web

This project is using Vite+, a unified toolchain built on top of Vite, Rolldown, Vitest, tsdown, Oxlint, Oxfmt, and Vite Task. Vite+ wraps runtime management, package management, and frontend tooling in a single global CLI called `vp`. Vite+ is distinct from Vite, and it invokes Vite through `vp dev` and `vp build`. Run `vp help` to print a list of commands and `vp <command> --help` for information about a specific command.

Docs are local at `node_modules/vite-plus/docs` or online at https://viteplus.dev/guide/.

## Built-in Commands vs Scripts

`vp <name>` runs a built-in command. `vp run <name>` runs a `package.json` script or a `vite.config.ts` task. Scripts cannot overwrite built-ins, so `vp dev` and `vp run dev` may do different things. Check `package.json` and `vite.config.ts` first, and run `vp run <name>` when the project defines a script or task with that name.

## Running Scripts

Run TypeScript and JavaScript files with `vpx <file>`, for example `vpx ./scripts/seed.ts --dry-run`. It handles enums, decorators, JSX, and tsconfig `paths`, so do not add `tsx` or `ts-node` to run scripts. `vpx --watch <file>` reruns the file when a file it uses changes, in place of `tsx watch`. `vp node <file>` runs plain Node.js.

## Tool Versions

Run `vp toolchain` to show versions and relationships in the active Vite+
release. Add a tool name to select part of the graph. For example, run
`vp toolchain vite`. Use `--global` to ignore the local `vite-plus` package. Use
`vp why <package>` to show the package-manager dependency graph.

## Review Checklist

- [ ] Run `vp install` after pulling remote changes and before getting started.
- [ ] Run `vp check` and `vp test` to format, lint, type check and test changes.
- [ ] Check if there are `vite.config.ts` tasks or `package.json` scripts necessary for validation, run via `vp run <script>`.
- [ ] If setup, runtime, or package-manager behavior looks wrong, run `vp env doctor` and include its output when asking for help.

<!--VITE PLUS END-->
