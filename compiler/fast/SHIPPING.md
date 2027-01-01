# Making this the compiler that ships

`nomen` (the npm package `nomen-lang`) is the TypeScript compiler today. This is how `nomenf` takes its place, and what
happens to the other two compilers. Stages 1 to 6 change nothing that ships: they add to `compiler/fast`, or to files that
only it uses. Stage 7 is the switch. Each stage ends with the checks in the README.

## Where it stands

- It runs every command that `nomen` has, all six demo projects check without an error, and the editors can use its language
  server.
- Programs for macOS and Linux on arm64 are made without `clang`. For x64 they are made through C, with `clang`. The compiler
  itself runs on all four.
- Only 19 of the examples in `README.md` and `SPEC.md` are treated differently.
- It is built by the version before it, and nothing it needs is in `src/`. The library is still made from `core/`.
- Stages 1 to 6 are done, but for the benchmark figures, which are measured just before the release.

## Decided here, unless you say otherwise

| Question                      | Plan                                                                                          |
| ----------------------------- | --------------------------------------------------------------------------------------------- |
| Version                       | 0.20.0, as a breaking release. `RULE_CHANGES.md` becomes its list of changes                  |
| Systems                       | macOS and Linux, arm64 and x64. On x64, `--arch c` is the default and needs `clang`           |
| Windows                       | Not in the first release. The current compiler has no runtime that was tested there           |
| `ios`, `android`, `web`       | Refused with a message, as now                                                                |
| `--trace`                     | Added before the switch: it is documented, and people use it                                  |
| `--fast-math`                 | `a * b + c` is one instruction, and through C `clang` may also reorder sums                   |
| The npm package               | One package with the four binaries (about 3 MB each) and the library, 6.2 MB to download      |
| `--arch js`                   | Node 25 or later, or a browser with WebAssembly Promise Integration. The README has to say so |
| The port and the old compiler | Deleted in stage 7. Git keeps them                                                            |

## Stages

### 1. Every system

- [x] Find out why the compiler made for x64 reads file names wrongly (`readdir` has another name there)
- [x] The library's objects for x64: macOS and Linux (`library.sh`)
- [x] `--arch c` by default on x64, and a clear error for `--arch aarch64` where it can't run
- [x] A script that makes the four binaries on this computer (`dev/release.sh`)
- [x] The tests with the x64 ones. On macOS 9,727 of 9,741 pass. Six expect what only arm64 does: a sum and a product in one
      instruction, the signal of a crash or of freeing twice, what `uname` says, and where the debug information is. The
      other eight are one file about `#raw`, which has other blocks left in it there and isn't built. On Linux (`dev/linux.py`,
      with musl, as the machine has no x64 glibc), 4,368 of 4,379 programs print the same. The others: three print the system,
      and the home folder; two write to a literal or need OpenSSL, which a static program can't load; three have musl write
      their first line at once; two depend on timing or TLS; and `clang` ends an endless loop

### 2. What is missing

- [x] `--trace`, with the reports that `docs/CLI.md` lists
- [x] `--fast-math`
- [x] Every option and setting in `docs/CLI.md` tried against it, and the differences listed

### 3. The package

- [x] A folder that becomes the npm package: a small starter, the binaries, the library, `NOMEN_AGENTS.md`
- [x] Installed from a `.tgz` into an empty folder, with no repository near it, on macOS and Linux: every command works
- [x] Without `clang`, `run`, `build` and `test` work on arm64, and say what is needed on x64

### 4. The documents

- [x] The examples: every one in the documents is checked by `dev/fences.mjs`, and does what the text says
- [x] `SPEC.md`, `MEMORY.md`, `CLI.md`, `README.md` and `NOMEN_AGENTS.md` say what this compiler does. They are in `docs/` here
      until the switch, as the current tests read the old ones. A change to the old ones on `main` has to be made here too
      (the copies are from `95cb552c5`)
- [x] The list of breaking changes, each with what to write instead (`docs/UPGRADING.md`)
- [ ] The README's benchmark figures, measured again just before the release

### 5. The editor and the site

- [x] The VS Code extension with this compiler: run, audit, debug, completion, formatting (`vscode/smoke.mjs`, `dev/editor.py`)
- [x] The playground compiles in the page itself, with this compiler as WebAssembly: 1.2 MB to get the first time, then about
      0.15 s a program. The server no longer compiles anything. `NOMEN_FAST=1 pnpm dev` in `site/` shows it
- [x] The API pages from `nomen docs --json`, and the errors page from `dev/catalog.py` (with `NOMEN_FAST=1` too)

### 6. Standing by itself

- [x] The library's scripts stop reading `src/`: the task runtime and the audit runtime are files of their own
- [x] It is built by an earlier version of itself: `build.sh`, from the last one that was made here or from the npm package. The
      compiler for a system that has none yet is made on another one (`dev/release.sh`), so there is no need for its C
- [x] The tests of the tree-sitter grammar, the extension and the site run without `src/`: `vp test --config
      vitest.tools.config.ts`, and `vscode/smoke.mjs`

### 7. The switch

**This needs your go-ahead: it deletes the other compilers and changes what ships.**

- [x] `core/` is the library: Nomen for everything but TLS, P-256, hidden input and the controls, which are in
      `library/native.c` and `library/controls.m`
- [ ] `compiler/fast/src` becomes `compiler/src`, and `src/`, `cli/src`, `lsp/src` and the port go
- [ ] `npm test` runs `nomen test`, and what is left in Vitest (grammar, extension, site)
- [ ] `AGENTS.md`, the release scripts and the bump files
- [ ] The extension: no snippet to debug JavaScript by its source map, which this compiler doesn't make (`vscode/package.json`,
      `vscode/debug`)
- [ ] The site: `NOMEN_FAST` is the only way, and `/api/compile`, `src/lib/core.ts` and the two stubs go

### 8. The release

Yours to do: publishing to npm and the marketplace, and deploying the site. Before it: the sanitizers, the fuzzers and the
whole suite on all four systems.

## Risks

- **Programs that stop compiling.** The rules are stricter in about 50 places. Most have a message that says what to
  write. What to look at first is which of them real programs run into.
- **Browsers without Promise Integration** can't run what `--arch js` makes, if it waits for anything.
- **A bug that only the new compiler has.** 0.19.1 stays on npm, so `npm i nomen-lang@0.19` is the way back.
