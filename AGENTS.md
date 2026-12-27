# AGENTS.md

This document provides guidelines for agentic coding agents working on the Nomen programming language compiler.

> **Working on Nomen _code_** (not the compiler itself)? Read
> [`NOMEN_AGENTS.md`](./NOMEN_AGENTS.md) instead — it's a tight, agent-focused
> reference covering commands, language directives, and a compressed spec.
> `nomen init <name>` copies it into new projects as `AGENTS.md`.

## The Nomen Language

The language's syntax and capabilites are documented in SPEC.md.

The memory model is documented in MEMORY.md.

## Build, Lint, and Test Commands

### Primary Commands

- `npm run build` - Build the project using tsup
- `npm run dev` - Watch mode for development (runs tsup --watch)
- `npm run check` - Run TypeScript type checking (tsc --noEmit)
- `npm test` - Run all tests using Vitest
- `npm run format` - Format code (`vp check --fix` — the Vite+ formatter; never Prettier)

### Running Single Tests

Use Vitest's filtering to run specific tests, inside the shared lock (next
section):

```bash
# Run tests matching a pattern
npm test -- -t "test name"

# Run a specific test file
npm test tests/function/build.test.ts

# Run tests in a directory
npm test tests/function/
```

### Running Tests (shared lock)

Several worktrees share this machine, and test runs that overlap slow each
other badly and fail spuriously (timeouts). Any run that compiles goes **one at
a time across all worktrees**, inside the shared lock in the repository's common
git dir. That means every `npm test` / `vp test` run, down to a single file or
`-t`: most test files build programs, and Vitest's global setup rebuilds the
System library after any edit to `src/` or `core/`.

```bash
L=/Users/andrewjk/Source/nomen/.git/nomen-full-test.lock; until mkdir "$L" 2>/dev/null; do sleep 5; done; trap 'rmdir "$L"' EXIT; npm test -- <files> > test.log 2>&1; grep -E "FAIL|Test Files|Tests " test.log
```

- Leave out `<files>` for the full suite. Run that once per batch of changes,
  before merging, not after each change: everyone else waits for it.
- Put all the files you need in one run, and hold the lock only while it runs,
  not while you read the results or fix something.
- `npm run check` and `vp check` don't need the lock.
- The lock is a directory: `mkdir` takes it atomically, and the `trap`
  removes it when the run ends. The path is the common git dir
  (`git rev-parse --git-common-dir`), so every worktree sees the same lock.
- Run it in the background and wait for it to finish; it waits for any run
  already holding the lock.
- Save the whole log (not `tail`), so a failure has a name.
- Never delete the lock unless you created it. If it looks stale (no vitest
  process running for it), tell the user instead of removing it.
- The same command works from the main checkout or any worktree: the Vitest
  config excludes `.claude/**`, so a run from the main checkout doesn't also
  collect the worktree copies under `.claude/worktrees/`. A run rewrites
  some tracked `output.txt` files; restore any you didn't mean to change
  before committing. Leave `test/out/system_lib/` alone: it is the prebuilt
  library and its records, and changing either makes the next run rebuild it.
- A run after a compiler edit is cold: every cached build is keyed on the
  hash of `src/`. To time a cold run without editing, set
  `NOMEN_CACHE_SALT=<anything new>`. Budget: a cold full run must stay
  under 15 minutes (13.6 min on 2026-12-26, on a busy machine).
- A cold run compiles every program, but only calls `clang` and runs the tests
  whose generated code changed since they last passed (`test/program_cache.ts`;
  `test/check_output.ts` for a program built alone). `NOMEN_TEST_RERUN=1` builds
  and runs them all anyway: use it before a release, or for a failure that
  comes and goes. Anything new that decides what a test's binary does (a
  `clang` flag, a linked object) must be part of the key.
- Every test links a prebuilt System library, which the global setup compiles
  first. If that fails, the run stops with `clang`'s errors before any test
  starts. **A harness fallback must be an error, never a slower way to pass**:
  a library that didn't compile once cost every run minutes for days, because
  each test quietly compiled it again.
- The prebuild makes six objects at once (each backend audited, plain and GUI)
  and takes over a minute after a compiler or library edit, however few tests
  the run has: collect edits before running rather than running after each.
- GUI test programs link `test/gui_quiet.m`, which keeps them out of the Dock
  and stops them taking the keyboard focus. Real programs don't have it.
- Test files share one module graph per worker (`isolate: false` in
  `vitest.config.ts`), so the compiler loads once per worker, not per file.
  `test/reset_global_state.ts` puts every `set_*_enabled` switch in `src/`
  and `process.env` back before each file. A new kind of global state that
  a test changes (anything other than those) must be reset there too.

### Don't overload the machine

Several sessions and the user share this computer, and the test lock only covers
test runs. Everything else you start is up to you to limit:

- **At most 6 compiler processes at once**, whatever starts them: `nomen check`,
  `nomen build`, `tsx` scripts, `clang`. Never start one per file with `&` in a
  loop; an agent once ran 95 checks that way and took the load past 400. Use a
  pool: `printf '%s\0' *.nm | xargs -0 -P 6 -n 1 <command>`.
- To check many small programs, call `parse` on each from one script. That loads
  the compiler once instead of once per program.
- Run one heavy job at a time: not a fuzzer, a sanitizer run or a benchmark
  alongside a test run of your own, and at most two fuzzers.
- Run `uptime` before a heavy job. If the load average is far above the number of
  cores (`sysctl -n hw.ncpu`), wait: the job would be slow and its tests would
  time out.
- When you stop a job, check that its processes are gone, and that the test lock
  is too if that job took it.

### Library bodies in tests

The parse helpers (`test/parse_with_imports.ts`, `test/spec/_helpers.ts`) skip
the System library functions a test's program never names, as `nomen build` does,
because checking them all costs more than most tests. The prebuild checks the
whole library for C and aarch64 before any test starts and stops the run on an
error; `test/library_check.test.ts` does it for JS (and, off macOS, for all three):
run it after any edit to `core/`. A test that uses `parse` directly should
use `parse_skipping` (`test/parse_with_imports.ts`) unless it is about the
library itself or needs every body checked. A test that
needs every body checked passes `skip_dead_library: false`;
`NOMEN_SKIP_DEAD_LIBRARY=0` turns the skip off for a whole run.

### Shared test programs (`output_batch`)

Most output tests use `output_batch` (`test/output_batch.ts`): every test in a
file is compiled into ONE program per backend, and each test runs it as its
own process. A test that doesn't compile inside that program is dropped and
built alone, and if the shared program fails to build, every test in the file
is built alone. Either one makes the file much slower, so each fallback
fails the test with its reason. Fix the compiler, or mark a test that
genuinely needs its own program (file-scope globals, a type shadowing
System's) `alone: true` with a comment saying why. `NOMEN_BATCH_STRICT=0`
turns the failures off (the tests then fall back silently), for a run that
needs to get past a known breakage.

### Attacking the checker (sanitizers and the prover fuzzer)

Nomen has no run-time check behind `.at()` or a borrow, so a program the checker
wrongly accepts reads bad memory, often while printing the right answer. Two
commands look for that. Neither is part of `npm test`.

- `npm run test:sanitize` runs the output tests' programs through the C backend
  under AddressSanitizer, then the concurrent ones under ThreadSanitizer. Add a
  filter to keep the test files whose path contains it, and `--address` or
  `--thread` for one of them: `npm run test:sanitize -- --address borrow view`.
  It takes the shared test lock itself, so **don't** wrap it in the `mkdir` loop
  above: it would wait for you forever.
- `npm run fuzz:prover` generates functions that guard an index and read, keeps
  the ones the checker accepts, and runs them on arguments chosen to break them.
  It runs for 5 minutes (`-- --minutes N`) from a random seed, which it prints.
  `-- --seed N --units 1` replays one. It needs no lock.

**Run them before a release**, not per commit, per batch or before merging. Which
ones depends on what changed since the last release:

| Changed                                                       | Run                          |
| ------------------------------------------------------------- | ---------------------------- |
| Constraints, bounds, narrowing or loop facts in `src/check/`  | `fuzz:prover`                |
| Borrows, views, moves or aliasing in `src/check/`             | `test:sanitize -- --address` |
| Destructors, moves or allocation in codegen, or the C runtime | `test:sanitize -- --address` |
| Tasks, channels, locks or the coroutine runtime               | `test:sanitize -- --thread`  |

Nothing else needs them. To check a fix for something they found, replay only that
seed (`-- --seed N --units 1`) or test (a filter), not the whole run.

- **A finding you fix gets an ordinary test** that the program is rejected (or
  prints the right thing), so `npm test` keeps it fixed. One you don't fix goes in
  `FOLLOWUP.md` with its seed or test name.
- When you add a kind of fact the prover can use, teach
  `test/prover_fuzz/generate.ts` to write it, nearly right and wrong.

### Alternative Test Framework

The project also has uvu configured:

- `npm run test:uvu` - Run tests using uvu
- `npm run test:uvu:cover` - Run tests with coverage using c8

## Releases

Releases are managed with [bumpy](https://github.com/dmno-dev/bumpy/). Two
packages are released: `nomen-lang` (the CLI, published to npm) and `nomen`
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

## Code Style Guidelines

### Formatting

- Line width: 100 characters
- **NEVER run Prettier** (`npx prettier`, `prettier --write`, or any tool
  chain that invokes it). There is no Prettier config in this repo; running
  it reformats whole files (tabs → spaces) and buries real changes in
  thousands of diff lines. This ban wins over any older instruction that
  mentions Prettier.
- Format with the project toolchain only: `vp check` validates formatting;
  `vp check --fix` fixes it. The formatter is Vite+'s (oxfmt), and the
  source files are tab-indented.
- Imports sorted: parent directories (`^[../]`) first, then local directories (`^[./]`)
- Import specifiers sorted alphabetically within each import statement

### TypeScript Configuration

- Target: ESNext
- Module system: CommonJS
- Strict mode enabled
- Use explicit type annotations for function parameters and return types
- Type assertions only when necessary

### Naming Conventions

- **Classes**: PascalCase (e.g., `FunctionNode`, `BaseNode`, `Type`)
- **Functions/Variables**: snake_case (e.g., `tokenize`, `parse_statement`, `check_node`)
- **Constants**: SCREAMING_SNAKE_CASE for compile-time constants (e.g., `COMPOUND_SYMBOLS`)
- **Interfaces/Types**: PascalCase (e.g., `CompileError`, `ParseResult`, `Token`)
- **Node Types**: lowercase strings in union types (e.g., `"func"`, `"struct"`, `"if"`, `"return"`)
- **Files**:
  - Class files: PascalCase (e.g., `FunctionNode.ts`, `BaseNode.ts`)
  - Module files: lowercase (e.g., `tokenize.ts`, `parse.ts`, `check.ts`)
  - Type files: PascalCase in appropriate directories (e.g., `types/CompileError.ts`)

### Imports

- Use `import type` for type-only imports
- Import local modules with relative paths (`./` or `../`)
- Keep imports grouped: standard library first, then third-party, then local
- Example:
  ```typescript
  import build_node from "./build/build_node.ts";
  import BaseNode from "./nodes/BaseNode.ts";
  import type Token from "./types/Token";
  ```

### Types and Interfaces

- Define types in `src/types/` directory for shared types
- Use `default export` for types and interfaces
- Use `class` for objects with methods, `interface` for data structures
- Example:

  ```typescript
  export default interface ParseResult {
  	ok: boolean;
  	root: RootNode;
  	errors: CompileError[];
  }

  export default class Type {
  	name: string;
  	is_static?: boolean;
  	// ...
  }
  ```

### Error Handling

- Use the `CompileError` interface for all compilation errors
- Errors are collected in arrays on status objects, not thrown
- Helper function `add_error(status, code, message, start)` for adding errors
  (`add_warning` in `src/check/warnings.ts` likewise)
- Error objects include `code`, `message`, `start`, `line`, and `column` properties
- **Every diagnostic has a stable code** from `src/error_codes.ts`: a
  snake_case name for the kind of error. The CLI and the editor link it to
  `https://nomenlang.dev/errors#<code>`, a page the site generates from the
  source (`site/scripts/error-catalog.ts`). A new diagnostic reuses the code
  of the error it is a form of, or registers a new one. Never rename or
  reuse a released code: links to it live in other people's logs.
  `test/error_codes.test.ts` fails on a registered code nothing reports.
- Always check `status.errors.length` before proceeding in multi-pass processes

### Node Architecture

- All nodes extend `BaseNode` with `node_type` and `start` properties
- Node types are defined in `src/nodes/NodeType.ts` as a union type
- Each node type has corresponding check/build functions
- Pattern: `check_<node_type>_node(node, status)` and `build_<node_type>_node(node, status)`

### Status Objects

Status objects track compilation state across passes:

- `ParseStatus`: tokens, index, stack, namespace, errors
- `CheckStatus`: stack, values, types, structs, traits, functions, allocations, errors
- `BuildStatus`: root, structs, traits, headers, code, scoped_declarations

### Testing Patterns

- Use Vitest: `import { expect, test } from "vitest";`
- Test functions use simple, descriptive names
- Helper functions available:
  - `test_error(source, message, line, column)` - Creates expected CompileError objects
  - `trim_test_build(code)` - Normalizes build output for comparison
- Common test structure:
  ```typescript
  test("test name", () => {
  	const input = `nomen code`;
  	const parsed = parse(input);
  	const result = build(parsed.root);
  	expect(parsed.errors).toEqual([]);
  	expect(trim_test_build(result.code)).toEqual(expected);
  });
  ```

### Project Structure

```
src/
  nodes/          - AST node definitions
  types/          - Shared type definitions (Result types, Error types)
  check/          - Type checking functions
  parse/          - Parsing functions
  build/          - Code generation functions
  tokenize.ts     - Lexical analysis
  parse.ts        - Main parse entry point
  check.ts        - Main type check entry point
  build.ts        - Main build entry point
tests/
  <feature>/      - Organized by language feature
    build.test.ts - Build/output tests
    errors.test.ts - Error handling tests
    parse.test.ts - Parsing tests
```

### SPEC Coverage Tests (`test/spec/`)

`test/spec/` groups SPEC.md's sections into a few files by area (one
`describe` block per section — find a section's block by its name). Files are
grouped rather than one per section because every test file pays a fixed import
cost. `docs_fences.test.ts` reads `SPEC.md` itself and compiles every valid
example, so those need no test of their own. The other files hold what it can't
check: that each error example produces its documented error, and cases the spec
describes but doesn't show.

- **Don't copy a valid example into a test.** An example that can't compile on
  its own needs an entry in `CONTEXT` (the declarations it assumes) or `SKIP`
  (with the reason) in `test/docs_fences.ts`.
- **Keep error examples in sync with `SPEC.md`.** When one is added, changed or
  removed, update its test in `test/spec/`.
- **Known SPEC/impl gaps** (features the spec documents but the compiler does
  not yet implement) are written as _negative_ tests that currently **fail**:
  they assert `errors` is empty and carry a `// TODO: enabled once ... (SPEC
  gap)` comment. When the feature lands, the test turns green automatically —
  do not delete or loosen it. Treat a newly-passing `test/spec/` test as a
  signal that the gap was closed.
- Run them with `npm test test/spec/` (or `npx vp test test/spec/`).

### README Coverage Tests (`test/readme/`)

`test/readme/` works the same way: `docs_fences.test.ts` compiles every valid
`nomen` block in `README.md`, and `readme.test.ts` holds only error examples and
cases the README doesn't show. Don't copy a valid example into it.

- Run them with `npm test test/readme/` (or `npx vp test test/readme/`).

### Tree-sitter grammar (`tree-sitter/`)

`test/tree_sitter_grammar.test.ts` keeps the tree-sitter grammar in step with
the language. It fails when:

- `tree-sitter/src/` wasn't regenerated after a `grammar.js` edit
  (`cd tree-sitter && npx tree-sitter generate`, then commit `src/`)
- a `tree-sitter/test/corpus/` case fails
- any `.nm` file under `core/`, `demos/` or `bench/`, or any README/SPEC code
  block, has an `ERROR`/`MISSING` node or a value-statement misparse
  (`npm run parse-all` in `tree-sitter/` lists them)
- a query in `tree-sitter/queries/` names a node the grammar doesn't have

**When you add or change syntax, extend `grammar.js` in the same change** and
add a corpus case for it. The CLI comes from `pnpm install` at the repo root
(`tree-sitter/` is a workspace package).

### Inline code blocks (`#raw`)

Raw code blocks let a function bypass the Nomen codegen and emit assembly or C
directly. Target selection is the ordinary `#if` fold (below) — the raw block
is wrapped like any other statement — and the opener names the block's own
nature:

```
#if META.arch == "c" {
    #raw {
        return ((unsigned int*)(unsigned long long)self->data)[i];
    }
}
#if META.arch == "aarch64" {
    #raw {
        ldr x0, [x19, #8]
    }
}
```

Each raw arm names its target explicitly — **do not use `else` (or `case _`) for a raw
arm**. `else` means "every other target", and for `META.arch` that includes
`"js"`, whose backend consumes neither native dialect (it ignores raw blocks
wholesale): the `else` arm would put aarch64 assembly (or C) into a
JS-checked tree. With explicit arms, a target that has no raw arm simply gets
an empty body (the JS case is exempt from the "no implementation for this
target" guard for exactly this reason; the C/aarch64 backends still error if
a raw-only function's arm is missing).

- **`#raw` (no arguments)** is the target's default dialect: raw AArch64
  assembly on the aarch64 backend (emitted inline), C source on the C
  backend. Use the aarch64 arm for performance-critical primitives (e.g.
  `umulh`, `get`/`set` limb accessors). The build links with `clang`, so
  compiler-rt builtins are available — a `bl ___udivti3` (or similar) call
  resolves at link time.
- **`#raw("c")`** marks C source that the aarch64 backend compiles via the
  companion file. **This is reserved for interfacing with UI/AppKit/UIKit
  code only** (see `core/System/Controls/`). Do **not** use companion-C to
  optimize non-UI hot paths — use an unmarked raw-asm arm (or a `bl` to a
  builtin) instead.
- **`#raw(…, "file")`** hoists the block to file scope (companion file /
  headers) instead of splicing it at its statement.
- The body is delimited by braces; braces inside strings and comments do not
  count (the tokenizer shares one scanner with the formatter — see
  `src/raw_block.ts`). The old ``` fence is **gone** — it is a parse error
  pointing here — as are the in-band `#c` / `#scope:` header lines (the
  opener's arguments replace them). Target selection lives in the `#if`
  (stage 5, docs/COMPTIME.md): a `#if`-selected block is checked only
  for its target, and a raw-only function whose every arm folds away is an
  error ("no implementation for this target").

### Compile-time conditionals (`#if` / `#switch`)

`#if META.arch == "c" { ... } else { ... }` and the multi-arm form

```
#switch {
    case META.arch == "aarch64" { ... }
    case META.arch == "c" { ... }
    case _ { ... }
}
```

select code per compile target before checking (SPEC, "Compile-Time
Conditionals"). `META.arch` is `"c"` / `"aarch64"` / `"js"`; `META.platform`
is `"macos"` / `"linux"` / `"windows"` (or whatever `--platform` passes).
Arms hold ordinary Nomen — statements in a body, or whole declarations at
file scope — and only the selected arm is checked, so dead arms may
reference names that don't exist for the target. Use it for
per-platform/per-target code in `core/`, demos and tests in preference to
duplicating whole files.

`#for field of META.info(T).fields { ... }` unrolls per struct field at
compile time (SPEC, "Compile-Time Reflection"). The binding exposes
`.name`, `.type.name`, `.get(obj)`, `.set(obj, value)`; comptime `if`
conditions over `field.type.name` fold to the live arm. Inside a generic
body the loop defers until specialization binds `T`, which is how one
generic serves every struct (the derive traits' defaults ARE reflection
walks — conformance binds them per conformer). Comptime string `+` folds
literals. Type bodies carry the pragmas too: `#if`/`#switch` select
fields/methods per target, `#for` generates members with `#{field.name}`
name splices, and a file-scope `#for` generates whole types (SPEC,
"Declaration Generation").

Attributes (SPEC, "Attributes") attach metadata to structs and fields:
`@sql_table("users")` above a struct, `@rename("user_name"), @sql_type("VARCHAR")`
above a field; `@flag` (no parens) is a flag. The compiler assigns no
meaning to them — generic code consumes them via
`META.info(T).attr(...)` / `field.attr(...)` / `field.has_attr(...)`
(has_attr folds in comptime `if`s). Attribute names are snake_case
lookup keys, not symbols — they never resolve as types or functions, and
the library type-link scan skips attribute-name tokens (so `@Table("users")`
does not drag `Controls::Table` in).

String conditions beyond `META.arch`/`META.platform` don't exist yet (no
rich `META` predicates — see stage 2 notes in `docs/COMPTIME.md`).

String convention (one ABI everywhere, both backends): raw bodies see the
same fat `string` values Nomen code sees — a C `char*` is the explicit
`.ptr` half (`.len` carries the byte count), a string RETURN must build the
`(nomen_string){ ptr, len }` pair itself, and aarch64 asm receives the
(ptr, len) register pair. Never re-derive length via `strlen` inside a raw
body. The only thin-`char*` boundary is `foreign func` (SPEC, Extern
Functions).

### Git commits

- Subject only: **< 50 characters**, starting with a type prefix (`Fix:` or `Feat:`, e.g. `!Fix:` for breaking changes)
- No commit body/description
- Include test `output.txt` files if any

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

### When Making Changes

#### Language Conventions

- Nomen does **not** support `else if`. When writing Nomen code, use a `switch`
  instead of `"else if"` or an `"else { if { ... } }"` chain. Nested `else`
  blocks containing another `if` (`else { if … { } }`) are also forbidden —
  pull the inner condition out into its own top-level `if` (when the
  conditions are independent) or fold the whole chain into a single `switch`.
- **This applies to ALL Nomen in the repo — not just `.nm` files**: doc
  examples, `test/spec/` and `test/readme/` blocks, test fixtures, demo
  programs, and template strings embedded in site/CLI code. Nomen inside a
  string literal is still Nomen code.
- Prefer inferred types. Don't spell out a type the initializer already says:
  write `const p = Point(2, 3)`, not `const Point p = Point(2, 3)`, and
  `var x = 5`, not `var int x = 5`. Annotate only when inference would be
  wrong or the annotation is load-bearing: no initializer, a nullable (where
  `null` infers nothing), a wider type like `int16`, fixed-length arrays, or
  a `pub` API signature. nomen check warns on the redundant ones; nomen
  format removes them. The full directive is in
  [`NOMEN_AGENTS.md`](./NOMEN_AGENTS.md) ("Prefer implicit types").

1. Always run `npm run check` after changes to verify type correctness
2. Run the affected tests, inside the shared lock (see "Running Tests")
3. Run `npm run format` before committing
4. If adding a new language feature, follow the pattern:
   - Create node type in `NodeType.ts`
   - Create node class in `src/nodes/`
   - Create parse function in `src/parse/`
   - Create check function in `src/check/`
   - Create build function in `src/build/`
   - Add tests in `tests/<feature>/`

#### Follow-Ups

- When you decide **not** to fix a bug or issue inline (e.g. it's out of scope
  for the current task), record it for later by adding a section to
  `FOLLOWUP.md` describing the issue (what you saw, where, and any relevant
  context). Create the file if it does not yet exist.

<!--VITE PLUS START-->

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
