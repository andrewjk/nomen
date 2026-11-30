# Nomen CLI Reference

The `nomen` command-line interface parses, type-checks, builds, links, and (optionally) runs Nomen programs. It can also reformat source and generate markdown documentation.

- **Binary:** `nomen-lang` package (`bin`: `nomen`)
- **Entry point:** [`bin/src/index.ts`](bin/src/index.ts)
- **Backend toolchain:** links with `clang`, so a working `clang` on `PATH` is required for `run` and `build`.

## Synopsis

```
nomen <command> [options]
nomen <command> --in <file|folder> [options]
```

When no `--in` is given, the CLI discovers what to compile from the current working folder (see [Input Resolution](#input-resolution)).

## Commands

| Command   | Description                                                                |
| --------- | -------------------------------------------------------------------------- |
| `run`     | Parse, check, build, link, **and execute** the program.                    |
| `build`   | Parse, check, build, **and link** the executable, but do not run it.       |
| `check`   | **Parse and check only** — no code generation, linking, or execution.      |
| `format`  | Reformat every `.nm` file under `--in` (or the current folder).            |
| `init`    | Scaffold a new project under `./<name>` with a starter layout.             |
| `test`    | Discover and run `*.test.nm` files with the `Tester` harness.              |
| `docs`    | Generate markdown documentation into a `docs/` folder.                     |
| `install` | Fetch the project's [dependencies](#dependencies) at their locked commits. |
| `update`  | Move every (or one named) dependency to its branch's latest commit.        |

An unknown or missing command prints the help text and exits with code `1`.

### `run`

```bash
nomen run --in app/main.nm
```

Full pipeline: parse → check → build → link with `clang` → execute the resulting binary. The program's stdout/stderr are inherited by the terminal, and a `Completed in <ms>` line is printed afterwards.

**Forwarding argv to the program.** Any tokens after a bare `--` are passed to the compiled program as its own argv, so a `main` that takes `(Init init)` can read them through `init.argc` / `init.args`:

```bash
nomen run --in app/main.nm -- file1 file2
```

The tokens after `--` are forwarded verbatim — option-like spellings (`--arch`, `-x`) are **not** re-parsed by nomen, and args containing spaces stay whole (the binary is launched with `execFileSync`, not via a shell). `build` does not forward or execute (it only links); use `run` when you want argv.

### `build`

```bash
nomen build --in app/main.nm --arch c
```

Same as `run` but stops after linking. The executable is written to the build folder (see [Build Output](#build-output)) and a `Built <path> in <ms>` line is printed. The program is **not** executed.

### `check`

```bash
nomen check --in app/main.nm
```

Runs parsing and type-checking only. Useful for fast feedback in editors and CI: no code is emitted, nothing is linked, nothing runs. Prints `Checked in <ms>` on success.

### `format`

```bash
nomen format                       # rewrite every .nm file under cwd
nomen format --in src              # rewrite every .nm file under src/
nomen format --check               # report what *would* change, write nothing
```

Re-indents and tidies every `.nm` file under the target folder. Formatting options are read from the nearest `package.jsonc`'s `format` block (see [Format Options](#format-options)). A file is **skipped** (left untouched) when formatting it would be considered unsafe — the skip reason is logged. Add `--check` for a dry-run: files are reported as changed but never written.

### `docs`

```bash
nomen docs --in app/main.nm
nomen docs                         # document the current package
```

Parses every `.nm` file in scope and writes one markdown file per source file into `<root>/docs/`, mirroring the source tree. For each top-level `pub` item (struct, class, trait, enum, bitset, function) it emits its doc comment and a list of `pub` members; undocumented `pub` items produce warnings.

The set of files documented depends on the target:

- A `package.jsonc` with an `exports` map → a **library**: every exported file is documented, using that package's resolved library.
- A `package.jsonc` with an `entry` (a `nomen init` project, or a package used as a [dependency](#dependencies)) → the `.nm` files in the entry's folder (`src/`) are documented into `<project>/docs/`.
- Otherwise → an **app / single-file**: the `.nm` files alongside the resolved input (or in the target folder) are documented together with their module siblings.

Dependencies are not documented — only the project's own files (each is parsed on its own, so calls into a dependency don't affect the output).

### `init`

```bash
nomen init myapp                 # scaffold ./myapp
```

Creates `./<name>` as a ready-to-run project:

```
myapp/
├── .gitignore       # ignores build/ and .nomen/
├── package.jsonc    # entry: src/main.nm
├── src/main.nm      # hello-world program
├── test/main.test.nm
├── README.md
└── AGENTS.md        # copied from the bundled Nomen agent template
```

The project's `System` library is resolved automatically from your `nomen-lang` install; `package.jsonc` carries a commented-out `imports.System` entry if you want to pin a local checkout instead.

The name must start with a letter and contain only letters, digits, `-` and `_`. The command exits `1` (without creating anything) when the name is missing or invalid, or when `./<name>` already exists. After scaffolding: `cd myapp && nomen run` (or `nomen test`).

### `test`

```bash
nomen test                         # run every *.test.nm under the cwd
nomen test --in src                # run every *.test.nm under src/
nomen test --filter list           # only files whose path matches /list/
nomen test --arch c                # use the C backend instead of AArch64
nomen test --release               # optimized builds — meaningful t.bench numbers
```

Discovers every `*.test.nm` file under `--in` (or the cwd), and for each one generates a `main` + per-benchmark timing harness, compiles and links it with `clang`, runs it, and renders vitest-style output from the records the binary streams back. See [TESTING.md](TESTING.md) for the full design.

A **test function** is any `pub func <name> = (ref Tester t)`; a **benchmark** is a test function whose body calls `t.bench(...)` / `t.bench_n(...)`. Files are compiled and run serially. Unlike the other commands, `test` exits **`1`** when any test fails or any file fails to build, and **`0`** only when everything passes — so it works as a CI gate. Each file's artifacts land in `<build_root>/build/test/`.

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

Resolves the `dependencies` of the nearest `package.jsonc` (and their dependencies, transitively), fetches each one with `git` into `.nomen/packages/`, and records the resolved commits in `package.lock.jsonc`. A dependency that is already locked stays at its locked commit — `install` never moves anything forward — so it is safe to run any time. See [Dependencies](#dependencies).

You rarely need to run it by hand: `run`, `build`, `check` and `test` perform the same step first, fetching only what is missing.

### `update`

```bash
nomen update                       # every dependency → latest commit of its branch
nomen update Allmark               # just this one
```

Like `install`, but ignores the lock for every dependency (or just the named one), re-resolving branches to their current tip and rewriting `package.lock.jsonc`. Tag and commit pins resolve to the same commit as before.

## Options

All options are global and accepted by every command (though only a subset are meaningful for each one).

### `--in`, `-i`

- **Type:** string
- **Applies to:** `run`, `build`, `check`, `format`, `docs`, `test`
- **Description:** The input `.nm` file **or** a folder of `.nm` files to process. For `test`, the folder to search recursively for `*.test.nm` files. If omitted, the CLI tries to discover the entry from the current folder (see [Input Resolution](#input-resolution)). Only `.nm` files are processed; other extensions are skipped with an "Unsupported file type" notice.

### `--out`, `-o`

- **Type:** string
- **Applies to:** (declared but currently unused)
- **Description:** Declared in the option parser but **not read** by the current implementation. Build artifacts are always written under `<build_root>/build/` (see [Build Output](#build-output)). Do not rely on this flag.

### `--config`, `-c`

- **Type:** string
- **Applies to:** `run`, `build`, `check`
- **Description:** Path to a JSON config file. If the file exists, its fields seed the build config before CLI flags override them. See [Config File](#config-file).

### `--watch`, `-w`

- **Type:** boolean
- **Applies to:** `run`, `build`, `check`
- **Description:** Watch the `--in` path for changes and re-run the pipeline on every file event. Only meaningful when `--in` points at a file or folder (it has no effect in discovery mode). Uses `chokidar`.

### `--filter`, `-f`

- **Type:** string (regex)
- **Applies to:** `test`
- **Description:** Only run `*.test.nm` files whose path matches this regex. Useful for running a single file (`--filter calc`) or a subtree (`--filter 'math/'`) during development.

### `--arch`, `-a`

- **Type:** string
- **Default:** `aarch64`
- **Applies to:** `run`, `build`, `test`
- **Choices:** `aarch64` | `c`
- **Description:** Target backend.
  - `aarch64` — emit AArch64 assembly (a `.s` file). **Default.** See [AARCH64.md](AARCH64.md).
  - `c` — emit C source. On macOS/iOS the generated file uses an `.m` extension (Objective-C runtime); elsewhere `.c`.

### `--platform`, `-p`

- **Type:** string
- **Default:** derived from the host OS (`darwin` → `macos`, `linux` → `linux`, `win32` → `windows`)
- **Applies to:** `run`, `build`
- **Choices:** `macos`, `ios`, `linux`, `android`, `windows`, `web`
- **Description:** Target platform. Selecting `macos` or `ios` adds Apple framework link flags (`-framework CoreGraphics -framework Foundation -framework AppKit -lobjc`) and forces the C-backend file extension to `.m`.

### `--lib`, `-l`

- **Type:** string
- **Applies to:** `run`, `build`, `check`, `test`
- **Description:** Path to the `System` library directory (the one containing a `package.jsonc`). If omitted, the CLI walks parent folders looking for either a `package.jsonc` with an `imports.System` entry or a `core/` subfolder containing a `package.jsonc`.

### `--audit`

- **Type:** boolean
- **Applies to:** `run`, `build`
- **Description:** Enable memory auditing of the generated program. When set, the audit runtime (`audit_runtime.c`) is compiled to an object file and linked into the binary. Requires a resolvable audit runtime (see `--audit-runtime`).

### `--audit-runtime`

- **Type:** string
- **Applies to:** `run`, `build` (only when `--audit` is set)
- **Description:** Explicit path to `audit_runtime.c`. If not supplied, the CLI searches each ancestor folder for `src/audit_runtime.c`. When `--audit` is set and no runtime can be resolved, the build fails with an error.

### `--release`, `-r`

- **Type:** boolean
- **Applies to:** `run`, `build`, `test`
- **Description:** Build with optimizations, matching the release builds other toolchains produce (`cargo --release`, `zig -O ReleaseFast`, `go build`):
  - For `test`, this applies to the compiled test/bench harness — without it, `t.bench` timings reflect unoptimized builds.
  - The generated C (and the aarch64 companion C file) is compiled with `clang -O3` instead of unoptimized.
  - The AArch64 assembly (assembled verbatim — clang's optimizer never sees it) is run through the compiler's own optimization passes: constant folding/propagation, dead-branch folding, strength reduction (`mul` by power-of-two → `lsl`), unreachable-code elimination, and branch/peephole cleanups. See [PERF.md](PERF.md) for the pass list and measured impact.

### `--fast-math`

- **Type:** boolean
- **Applies to:** `run`, `build`
- **Description:** Opt in to floating-point reassociation and FMA contraction (the aarch64 backend's analog of clang's `-ffast-math` + its default `-ffp-contract=fast`):
  - Float loop reductions (`acc = acc + …`, `acc += …`, `*`/`*=`) vectorize under NEON — a vector accumulator plus a horizontal combine replaces the sequential scalar sum. The pairwise summation order differs, so **results may differ in the last ulp**.
  - Float expressions fuse `a*b ± c` into single-rounding `fmadd`/`fmsub`/`fnmadd` (scalar) and `fmla`/`fmls` (vector bodies) — the same contraction clang applies by default at `-O2`.
  - With the flag off, every vectorized loop is bit-exact and reductions stay scalar. See [PERF.md](PERF.md).

### `--check`

- **Type:** boolean
- **Applies to:** `format`
- **Description:** Dry-run formatter mode. Files are scanned and any that _would_ be reformatted are reported as changed, but **no files are written**. (Note: this is a separate flag from the `check` _command_.)

### Help

`-h` / `--help` prints the full usage text (command list + options). Passing no recognized command also prints help and exits `1`.

## Input Resolution

When `--in` is **not** supplied, `run`, `build`, and `check` resolve an entry from the current working folder in this order:

1. **`package.jsonc` `entry`** — if `./package.jsonc` parses and contains an `entry` field, that file is used (resolved relative to the package root). The build root is the package folder.
2. **A single `.nm` file in the cwd** — if exactly one `.nm` file sits directly in the working folder, it is used. The build root is the cwd.
3. **Multiple `.nm` files** — the CLI lists them and asks you to pick one with `--in`, then exits.
4. **Nothing found** — prints `"Nothing to compile..."` guidance and exits.

When `--in` **is** supplied, the build root is the nearest ancestor folder (or the input folder itself) containing a `package.jsonc`; without one it falls back to the input's own folder, so standalone files keep building next to their source.

## Build Output

All generated artifacts are written to `<build_root>/build/` (created if missing), regardless of `--out`. A `*.test.nm` file's artifacts go to `<build_root>/build/test/` instead, keeping program and test outputs separate:

| Artifact                        | When emitted                                               |
| ------------------------------- | ---------------------------------------------------------- |
| `main.h`                        | Always (for `run` / `build`).                              |
| `<basename>.s`                  | `--arch aarch64` (the default).                            |
| `<basename>.m`                  | `--arch c` on `macos` / `ios`.                             |
| `<basename>.c`                  | `--arch c` on other platforms.                             |
| `<basename>`                    | The linked executable (`run` / `build`).                   |
| `<basename>_companion.m` / `.c` | Only when the backend emits a companion file (UI interop). |
| `audit_runtime.o`               | When `--audit` is set.                                     |

`<basename>` is the `--in` filename without its `.nm` extension.

## Config File

`--config` points to a JSON file whose fields seed the build config before CLI flags are applied. Recognized fields:

```json
{
	"arch": "c",
	"platform": "macos",
	"lib": "../core",
	"audit": false,
	"audit_runtime": "../src/audit_runtime.c",
	"release": true
}
```

CLI flags (`--arch`, `--platform`, `--lib`, `--audit`, `--audit-runtime`, `--release`, `--fast-math`) override any corresponding config-file value. If a field is absent everywhere, its built-in default applies (`arch = aarch64`, `platform = host-derived`, `release = false`, `fast_math = false`).

## `package.jsonc`

Several behaviors key off a JSON-with-comments `package.jsonc` discovered by walking up from the input file (or cwd):

| Field            | Used by                                  | Meaning                                                                       |
| ---------------- | ---------------------------------------- | ----------------------------------------------------------------------------- |
| `entry`          | input resolution (`run`/`build`/`check`) | Path to the project's main `.nm` file.                                        |
| `imports.System` | library resolution                       | Path to the `System` library folder.                                          |
| `exports`        | `docs`, library detection                | Map of name → glob pattern; a package with `exports` is treated as a library. |
| `format`         | `format` command                         | A [Format Options](#format-options) block.                                    |
| `dependencies`   | `install`, `update`, and every compile   | Map of import name → package. See [Dependencies](#dependencies).              |

### Format Options

The `format` block (also readable from a `core/package.jsonc`) controls `nomen format`. Any omitted field falls back to the built-in default:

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

A project can depend on Nomen packages hosted in git repositories (typically on GitHub). Declare them in `package.jsonc`:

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

Generate documentation for a library:

```bash
nomen docs --in core/System
```

Run with memory auditing enabled:

```bash
nomen run --in app/main.nm --audit --audit-runtime ../src/audit_runtime.c
```

Let the CLI discover the entry from `package.jsonc`:

```bash
nomen run
```

## Exit Codes

| Code | Meaning                                                                                                 |
| ---- | ------------------------------------------------------------------------------------------------------- |
| `0`  | Success (`docs`/`format` complete, pipeline ok, or all tests passed).                                   |
| `1`  | Unknown/missing command, no input discovered, a dependency error, or (for `test`) a test/build failure. |

Compile/check errors do **not** set a non-zero exit code for `run`/`build`/`check` — they are rendered to the console and the file is skipped, but the process still exits `0`. Treat the presence of rendered errors in the output as the failure signal in CI. The `test` command is the exception: it exits `1` on any test failure or build error so it can gate CI.
