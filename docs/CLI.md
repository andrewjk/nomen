# Nomen CLI Reference

The `nomen` command creates, checks, builds, runs, formats, tests and documents Nomen programs.

Install it with `npm i -g nomen-lang`. `run`, `build` and `test` link with `clang`, so you need `clang` on your `PATH`. The JavaScript backend needs only Node.

## Synopsis

```
nomen <command> [options]
nomen <command> --in <file|folder> [options]
```

Without `--in`, `run`, `build` and `check` work out what to compile from the current folder (see [Input Resolution](#input-resolution)).

## Commands

| Command    | Description                                                     |
| ---------- | --------------------------------------------------------------- |
| `init`     | Create a new project in `./<name>`.                             |
| `run`      | Build the program and run it.                                   |
| `build`    | Build the program without running it.                           |
| `check`    | Report errors and warnings without generating code.             |
| `debug`    | Build with debug info and start `lldb` on the program.          |
| `format`   | Reformat every `.nm` file under `--in` (or the current folder). |
| `test`     | Run the tests in `*.test.nm` files.                             |
| `docs`     | Generate Markdown documentation from doc comments.              |
| `install`  | Fetch [dependencies](#dependencies) at their locked commits.    |
| `update`   | Move dependencies to the latest commit of their branch.         |
| `lsp`      | Start the [language server](EDITORS.md) over stdio.             |
| `lib-path` | Print the path of the `System` library bundled with the CLI.    |

A missing or unknown command prints the help and exits with code `1`.

### `run`

```bash
nomen run --in app/main.nm
```

Checks, builds and links the program, then runs it. The program shares your terminal, and a `Completed in <ms>` line follows.

**Passing arguments to your program.** Everything after a bare `--` goes to the program, where a `main` that takes `(Init init)` reads it through `init.argv` (the program name is at index 0):

```bash
nomen run --in app/main.nm -- file1 file2
```

Arguments are passed through exactly, with no shell in between: `--arch` after the `--` is not read by `nomen`, and an argument containing spaces stays whole.

### `build`

```bash
nomen build --in app/main.nm --arch c
```

Like `run`, but stops after linking. The executable goes in the build folder (see [Build Output](#build-output)), or wherever `--out` says, and a `Built <path> in <ms>` line is printed.

`NOMEN_CC` replaces `clang` as the C compiler, assembler and linker. Use it to cross-compile, for example to AArch64 Linux from macOS:

```bash
NOMEN_CC="zig cc -target aarch64-linux-gnu.2.36" nomen build --in app/main.nm --arch aarch64 --platform linux
```

### `debug`

```bash
nomen debug --in app/main.nm -- arg1 arg2
```

Builds like `build` (always with debug info), then starts `lldb -- <binary> [args]` with the terminal attached. Set `NOMEN_DEBUGGER=gdb` to use gdb instead. With `--arch js` it runs `node --inspect-brk --enable-source-maps` on the emitted module. See [DEBUGGING.md](DEBUGGING.md).

### `check`

```bash
nomen check --in app/main.nm
```

Parses and type checks, then stops. It's the quickest way to get feedback, in an editor or in CI. Prints `Checked in <ms>` on success.

```bash
nomen check --fix                  # apply the safe fixes, then check again
nomen check --json                 # print the diagnostics as JSON
```

**`--fix`** writes the fixes the compiler suggests for your files, such as a missing `mv` or a `var` that could be `const`, then reports what's left. After each batch it checks the program again, and undoes a fix that leads to an error it can't fix. Fixes that change a function's signature are never applied: they are a promise to callers, so they are yours to make.

**`--json`** prints one report on stdout and nothing else there:

```json
{
	"version": 1,
	"ok": true,
	"files_checked": 1,
	"errors": 0,
	"warnings": 1,
	"diagnostics": [
		{
			"severity": "warning",
			"code": "variable_never_changed",
			"message": "Variable 'm' is never changed, consider using const",
			"file": "src/main.nm",
			"line": 3,
			"column": 6,
			"url": "https://nomenlang.dev/errors#variable_never_changed",
			"fix": {
				"title": "Use `const`",
				"safe": true,
				"edits": [
					{
						"file": "src/main.nm",
						"line": 3,
						"column": 2,
						"end_line": 3,
						"end_column": 5,
						"text": "const"
					}
				]
			}
		}
	],
	"fixed": []
}
```

- Lines and columns count from 1, and columns count UTF-16 units. An edit replaces the text up to, but not including, its end.
- `safe` is false for a fix that changes a signature.
- `notes` lists related places, such as the call that instantiated a generic function. A diagnostic with no place in the source has no `file`, `line` or `column`.
- `fixed` lists what `--fix` changed, when both are given. Positions are from before each change.
- `version` goes up if a field is removed or changes meaning. New fields may appear at any time.
- The exit status is 1 if there are errors. If nothing could be checked (a missing file, say), the reason is on stderr and stdout may be empty.

### `format`

```bash
nomen format                       # rewrite every .nm file under cwd
nomen format --in src              # rewrite every .nm file under src/
nomen format --check               # report what *would* change, write nothing
```

Tidies every `.nm` file under the target folder, skipping fetched dependencies. It also applies the compiler's fixes for how ownership is spelled. Options come from the `format` block of the nearest `package.jsonc` (see [Format Options](#format-options)). A file that can't be formatted safely is left alone, and the reason is printed. `--check` reports what would change without writing anything.

### `docs`

```bash
nomen docs --in app/main.nm
nomen docs                         # document the current package
```

Writes a Markdown file for each source file into `<root>/docs/`, mirroring the source tree. It covers each top-level `pub` item (struct, trait, enum, bitset, function or constant) with its doc comment and `pub` members, and warns about any `pub` item without a comment. `--json` also writes the same information to `docs/api.json`.

Which files are documented depends on what you point it at:

- A `package.jsonc` with an `exports` map → a **library**: every exported file is documented, using that package's resolved library.
- A `package.jsonc` with an `entry` (a `nomen init` project, or a package used as a [dependency](#dependencies)) → the `.nm` files in the entry's folder (`src/`) are documented into `<project>/docs/`.
- Otherwise → an **app / single-file**: the `.nm` files alongside the resolved input (or in the target folder) are documented together with their module siblings.

Only your own project's files are documented, not its dependencies.

### `init`

```bash
nomen init myapp                 # scaffold ./myapp
```

Creates a project that's ready to run:

```
myapp/
├── .gitignore       # ignores build/ and .nomen/
├── package.jsonc    # entry: src/main.nm
├── src/main.nm      # hello-world program
├── test/main.test.nm
├── README.md
└── AGENTS.md        # copied from the bundled Nomen agent template
```

The `System` library comes from your `nomen-lang` install. To use a local copy instead, uncomment `imports.System` in `package.jsonc`.

A name must start with a letter and contain only letters, digits, `-` and `_`. Nothing is created if the name is invalid or `./<name>` already exists. Once it's done, `cd myapp` and `nomen run` (or `nomen test`).

### `test`

```bash
nomen test                         # run every *.test.nm under the cwd
nomen test --in src                # run every *.test.nm under src/
nomen test --filter list           # only files whose path matches /list/
nomen test --arch c                # use the C backend instead of AArch64
nomen test --release               # optimized builds — meaningful t.bench numbers
```

Finds every `*.test.nm` file under `--in` (or the current folder), builds each into its own program, runs it and reports the results. See [TESTING.md](TESTING.md).

A test is any `pub func <name> = (ref Tester t)`. A function in a test file that looks like a test but has another signature is an error. A benchmark is a test that calls `t.bench(...)` or `t.bench_n(...)`. `test` exits with `1` if any test fails or any file doesn't build, so you can use it in CI. `--jobs` limits how many files run at once, and build files go in `<build_root>/build/test/`.

```nomen
import System
import System::Test

pub func test_add = (ref Tester t) {
	t.expect(add(1, 1) == 2, "1 + 1 should be 2")
}
```

### `install`

```bash
nomen install                      # fetch every dependency, write package.lock.jsonc
```

Fetches the dependencies listed in `package.jsonc`, and theirs in turn, into `.nomen/packages/`, recording each commit in `package.lock.jsonc`. Anything already locked stays where it is, so `install` is safe to run at any time. See [Dependencies](#dependencies).

You rarely need it: `run`, `build`, `check` and `test` fetch anything missing before they start.

### `update`

```bash
nomen update                       # every dependency → latest commit of its branch
nomen update Allmark               # just this one
```

Like `install`, but ignores the lock for every dependency, or just the one you name, moving branches to their latest commit and rewriting `package.lock.jsonc`. Tag and commit pins stay put.

## Options

| Option               | Short | Commands                        | Description                                                                             |
| -------------------- | ----- | ------------------------------- | --------------------------------------------------------------------------------------- |
| `--in <path>`        | `-i`  | most                            | The `.nm` file or folder to work on. For `test`, the folder to search.                  |
| `--out <path>`       | `-o`  | `run`, `build`                  | Where to write the executable. Default: `<build_root>/build/<name>`.                    |
| `--arch <a>`         | `-a`  | `run`, `build`, `check`, `test` | `aarch64` (default), `c` or `js`.                                                       |
| `--platform <p>`     | `-p`  | `run`, `build`, `check`         | `macos`, `ios`, `linux`, `android`, `windows` or `web`. Default: the machine you're on. |
| `--release`          | `-r`  | `run`, `build`, `test`          | Optimize. Use it for meaningful benchmark numbers.                                      |
| `--debug`            | `-g`  | `run`, `build`, `debug`, `test` | Emit [debug info](DEBUGGING.md). On unless `--release`, off for `test`.                 |
| `--fast-math`        |       | `run`, `build`                  | Allow floating-point results to be reordered for speed.                                 |
| `--watch`            | `-w`  | `run`, `build`, `check`         | Start again whenever the input changes.                                                 |
| `--config <path>`    | `-c`  | `run`, `build`, `check`         | A JSON [config file](#config-file).                                                     |
| `--lib <path>`       | `-l`  | `run`, `build`, `check`         | The `System` library folder (the one with its `package.jsonc`).                         |
| `--audit`            |       | `run`, `build`, `test`          | Check the running program for memory problems.                                          |
| `--audit-runtime`    |       | `run`, `build`, `test`          | Path to `audit_runtime.c`. Rarely needed: a copy ships with the CLI.                    |
| `--trace[=<report>]` |       | `run`, `build`                  | Time each function and count its allocations. See [Tracing](#tracing).                  |
| `--filter <re>`      | `-f`  | `test`                          | Only run test files whose path matches this regular expression.                         |
| `--jobs <n>`         | `-j`  | `test`                          | How many test files to run at once. Default: the number of CPUs.                        |
| `--check`            |       | `format`                        | Report what would change without writing. (Not the same as the `check` command.)        |
| `--json`             |       | `check`, `docs`                 | `check`: print the diagnostics as JSON. `docs`: also write `docs/api.json`.             |
| `--fix`              |       | `check`                         | Apply the safe fixes, then check again.                                                 |
| `--help`             | `-h`  | all                             | Show the help.                                                                          |

### Targets

`--arch` picks the backend:

- `aarch64` writes AArch64 assembly (`.s`). See [AARCH64.md](AARCH64.md).
- `c` writes C (`.m` on macOS and iOS, `.c` elsewhere).
- `js` writes a JavaScript module (`.mjs`), which `run` executes with Node. Set the `NODE` environment variable to use a different `node`. See [JS.md](JS.md).

Targeting `macos` or `ios` links the Apple frameworks.

### Optimization

`--release` compiles C with `clang -O3`, and runs the compiler's own optimization passes over AArch64 assembly. See [PERF.md](PERF.md).

`--fast-math` lets float loops like `acc += …` vectorize, and fuses `a*b ± c` into one instruction. Results can differ in the last digit. Without it, vectorized code gives exactly the same results as scalar code.

### Tracing

`--trace` shows which of your functions take the time and which make the allocations:

```bash
nomen run --in app/main.nm --release --trace
```

```
Time by function (27.7 ms in all)

 self %       self      total        calls  self/call  function
  81.2%    22.5 ms    27.1 ms         2048    11.0 us  parse_line
  16.6%     4.6 ms     4.6 ms        30720     149 ns  Token.kind
   2.2%   612.0 us    27.7 ms            1   612.0 us  main
```

`self` is time in the function itself, and `total` includes what it called. The second table, of allocations, has the bytes each function allocated itself and `with callees`.

`--trace=<report>` picks something else:

| Report          | What you get                                                                  |
| --------------- | ----------------------------------------------------------------------------- |
| `summary`       | The top ten by time and by allocation. The default.                           |
| `time`, `alloc` | One of the two tables.                                                        |
| `<name>.json`   | A timeline to open at [ui.perfetto.dev](https://ui.perfetto.dev).             |
| `<name>.folded` | Call stacks with their time in nanoseconds, for tools that draw flame graphs. |

After `nomen build --trace`, choose the report when you run the program: `NOMEN_TRACE=trace.json ./build/main`.

- Only your own functions are listed. Time and allocations in the `System` library count towards the function that called it.
- Every thread and coroutine gets its own row on the timeline. While a coroutine is parked its functions' clocks stop, and the timeline shows the gap as `(parked)`. A thread that waits is still counted.
- Tables go to stderr when the program exits. A program killed by a signal prints nothing.
- Tracing costs roughly 50 ns per call, so a function that does very little looks slower than it is. Functions marked `inline` on AArch64 are counted as part of their caller.
- The timeline keeps the last million calls. Set `NOMEN_TRACE_EVENTS` to keep more.
- `--trace` needs a native build. For `--arch js`, run the generated module with `node --cpu-prof`.

## Input Resolution

Without `--in`, `run`, `build` and `check` look in the current folder:

1. If `package.jsonc` has an `entry`, that file is used.
2. Otherwise, if there's exactly one `.nm` file, it's used.
3. If there are several, they're listed and you're asked to pick one with `--in`.
4. If there are none, you're told there's nothing to compile.

The build root is the nearest folder at or above the input that contains a `package.jsonc`. Without one, it's the input's own folder.

## Build Output

Build files go in `<build_root>/build/`, and test builds in `<build_root>/build/test/`:

| File                            | What it is                                       |
| ------------------------------- | ------------------------------------------------ |
| `main.h`                        | Generated header (native backends).              |
| `<basename>.s`                  | Assembly (`--arch aarch64`).                     |
| `<basename>.m` or `.c`          | C source (`--arch c`).                           |
| `<basename>.mjs`                | JavaScript module (`--arch js`).                 |
| `<basename>`                    | The executable, unless `--out` says otherwise.   |
| `<basename>_companion.m` / `.c` | Extra C for UI and runtime support, when needed. |
| `audit_runtime.o`               | Memory auditing support (`--audit`, `--trace`).  |
| `trace_runtime.o`               | Tracing support (`--trace`).                     |

`<basename>` is the input file's name without `.nm`.

## Config File

`--config` takes a JSON file of build settings:

```json
{
	"arch": "c",
	"platform": "macos",
	"lib": "../core",
	"audit": false,
	"audit_runtime": "../src/audit_runtime.c",
	"trace": false,
	"release": true
}
```

A flag on the command line overrides the same setting in the file.

## `package.jsonc`

`package.jsonc` (JSON with comments) describes a project. The CLI looks for it in the input's folder and the folders above:

| Field            | Used by                                  | Meaning                                                                       |
| ---------------- | ---------------------------------------- | ----------------------------------------------------------------------------- |
| `entry`          | input resolution (`run`/`build`/`check`) | Path to the project's main `.nm` file.                                        |
| `imports.System` | library resolution                       | Path to the `System` library folder.                                          |
| `exports`        | `docs`, library detection                | Map of name → glob pattern; a package with `exports` is treated as a library. |
| `format`         | `format` command                         | A [Format Options](#format-options) block.                                    |
| `dependencies`   | `install`, `update`, and every compile   | Map of import name → package. See [Dependencies](#dependencies).              |

### Format Options

The `format` block controls `nomen format`. Leave a setting out to get its default:

| Field                   | Type    | Default | Description                                                                 |
| ----------------------- | ------- | ------- | --------------------------------------------------------------------------- |
| `print_width`           | number  | `100`   | Column to wrap argument lists at.                                           |
| `sort_imports`          | boolean | `true`  | Sort each run of `import` lines alphabetically.                             |
| `use_tabs`              | boolean | `true`  | Indent with tabs rather than spaces.                                        |
| `trailing_comma`        | boolean | `true`  | Keep a trailing comma on multi-line array literals.                         |
| `strip_redundant_types` | boolean | `true`  | Drop declared types the value already states (e.g. `var Text t = Text(w)`). |
| `tab_width`             | number  | `4`     | How wide a tab is, when measuring against `print_width`.                    |

Example:

```jsonc
{
	"format": {
		"print_width": 120,
		"use_tabs": true,
	},
}
```

## Dependencies

A project can depend on Nomen packages in git repositories. List them in `package.jsonc`:

```jsonc
{
	"name": "App",
	"entry": "src/main.nm",
	"dependencies": {
		// Short form: a URL, or GitHub `owner/repo` shorthand.
		"Greet": "someone/greet",
		// Long form: `url` is required; the rest is optional.
		"Allmark": {
			"url": "https://github.com/andrewjk/allmark",
			"folder": "nomen", // the package's folder within the repo (monorepos)
			"branch": "main", // default: main, falling back to master
		},
		// Pin a tag or a commit instead of tracking a branch.
		"Pinned": { "url": "https://github.com/someone/pinned", "tag": "v1.2.0" },
		"Exact": { "url": "https://github.com/someone/exact", "commit": "4f2a9c1" },
	},
}
```

Give at most one of `branch`, `tag` or `commit`. With none, the `main` branch is used, falling back to `master` when the repository has no `main`.

**Importing.** The key is the dependency's import name and root namespace, so it must be an identifier (`System` is reserved). `import Allmark` pulls in the `.nm` files at the root of the package's sources (namespace `Allmark`); `import Allmark::types` pulls in its `types/` folder (namespace `Allmark::types`), just like a program's own folders. Dependency code follows the usual [visibility rules](../SPEC.md#visibility-modifiers): only `pub` names are reachable, and only through an import. A dependency is a package boundary, like `System`: its code cannot reach the consuming program's names. A package's own `func main` is dropped when it is compiled as a dependency.

**Package layout.** A package's sources are the folder of its `package.jsonc` `entry` (e.g. `src/` for a `nomen init` project), else its `src/` folder, else the package folder itself. A package can declare its own `dependencies`; they are resolved transitively and are importable by it under their own names.

**Fetching and the lock file.** Packages are fetched with `git` (a shallow fetch of the exact commit) into `.nomen/packages/<Name>-<commit>/` in the project root — add `.nomen/` to your `.gitignore` (`nomen init` does). The resolved commit of every dependency, direct and transitive, is recorded in `package.lock.jsonc`; commit it so that every checkout builds the same code. While a dependency's manifest entry is unchanged, its locked commit is used; editing the entry (a new URL, folder, branch, tag or commit) re-resolves it on the next install. `nomen update` moves branches forward. Checkouts no longer referenced by the lock are removed.

**Automatic install.** `run`, `build`, `check` and `test` install missing dependencies before compiling (at their locked commits), so a fresh clone builds with no extra step. If a dependency is declared but not installed, a compile that imports it fails with `dependency '<Name>' is not installed — run \`nomen install\``.

**Errors.** Resolution stops with a `Dependency error:` message (and exit code `1`) when:

- the repository cannot be reached — it does not exist, it is private and git has no credentials for it (git is never allowed to prompt), or the network is down;
- the requested branch, tag or commit does not exist, or the repository has neither `main` nor `master`;
- the `folder` does not exist in the repository;
- the dependency graph has a cycle (`dependency cycle: A -> B -> A`);
- two packages require different versions (refs) of the same package, one name refers to two different packages, or one package is required under two names.

**Private repositories.** Use a URL git can authenticate: an SSH URL (`git@github.com:owner/repo.git`) with a key loaded, or an HTTPS URL with a credential helper configured.

## Examples

Run the default backend (AArch64) and execute:

```bash
nomen run --in app/main.nm
```

Build for the C backend on macOS without running:

```bash
nomen build --in app/main.nm --arch c --platform macos
```

Type-check only, watching for changes:

```bash
nomen check --in app/main.nm --watch
```

Reformat a folder (dry-run first):

```bash
nomen format --in src --check
nomen format --in src
```

Document a library:

```bash
nomen docs --in core/System
```

Run with memory auditing enabled:

```bash
nomen run --in app/main.nm --audit
```

Let the CLI discover the entry from `package.jsonc`:

```bash
nomen run
```

## Exit Codes

| Code | Meaning                                                              |
| ---- | -------------------------------------------------------------------- |
| `0`  | Success.                                                             |
| `1`  | A compile error, test failure, dependency error, or unknown command. |

`run` exits with your program's own exit code, or 128 plus the signal number if a signal ended it.
