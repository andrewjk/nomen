# Silk

Silk is a systems language that starts from C and replaces it piece by piece: no preprocessor, real modules, a borrow checker with lifetimes, automatic cleanup, tagged enums, generics and interfaces, while still importing C headers directly. Its more unusual feature is `effect fn`, a function whose signature lists both its possible errors and the services it needs. The compiler is written in Silk, includes a C compiler as a baseline, and puts most of its effort into fast rebuilds. It isn't aimed at agents in particular.

Repo: <https://github.com/silk-lang/silk> | 146 stars, created 2026-08-03, last commit 2026-12-24 | MIT | Written in Silk (GitHub labels it C) | Dev builds for Linux x86-64 and Apple Silicon | Read at `788a77e`

## How it differs from Nomen

| Area                 | Silk                                                                                      | Nomen                                              |
| -------------------- | ----------------------------------------------------------------------------------------- | -------------------------------------------------- |
| Memory               | Ownership with `&T` / `&mut T`, written lifetimes where needed, `Drop`                    | Ownership with `ref` / `mv`, no lifetimes to write |
| Heap                 | Allocators passed explicitly                                                              | Built in; `Arena` when wanted                      |
| Unsafe code          | `unsafe { }` anywhere                                                                     | System library only                                |
| Conditions on values | None found                                                                                | Proved at compile time                             |
| Errors               | `Result`, or several separate error types in one signature: `! NetworkError, DecodeError` | One error type per function: `T ! E`               |
| Dependencies         | Services in the signature: `? HttpClient, Cache`                                          | Passed as parameters                               |
| Compile-time code    | `const fn`, `static for`, reflection                                                      | `#if`, `#for`, `META`; no function calls           |
| Calling C            | `import c "header.h"`                                                                     | `foreign func`, declared by hand                   |
| Backends             | Own for x86-64 and AArch64, or LLVM; WebAssembly through LLVM                             | Own AArch64, C, JavaScript                         |
| Rebuilds             | Cached per function, shared across projects                                               | System library object cached; user code rebuilt    |
| Tests                | Unchanged tests skipped; JSON output                                                      | All tests run                                      |

**The signature lists what a function needs.** `effect fn fetch() -> i32 ! NetworkError, DecodeError ? HttpClient` can fail in two ways and needs an HTTP client. Calling it only builds a value; `run` executes it. A caller handles one error type or supplies one service, and the type shrinks to what's left. This is the "declared services" idea of item 6 in [BLOOD.md](BLOOD.md#6-declared-services-needs-and-provide), with a working implementation to look at.

**Rebuilds are a rule, not a feature.** [docs/invariants.md](https://github.com/silk-lang/silk/blob/main/docs/invariants.md) numbers the promises the compiler must keep, such as "editing a function body causes no re-checking of any importer". Each has a named test.

## A taste

From the [effect rows guide](https://github.com/silk-lang/silk/blob/main/docs/effect-rows.md):

```silk
effect fn load() -> i32 ! DecodeError ? HttpClient {
  return run fetch() |> Effect.catch<NetworkError>(|err| 0)
}
```

`fetch` could also fail with `NetworkError`. Handling it here removes it from the signature.

## Worth adapting

### 1. Skip tests that can't have changed (medium to large)

`silk test` records which functions each test ran, with a hash of each function's meaning, plus the files, folders and environment variables it read. Next time, a test is skipped if none of those changed. A test that reads the clock, starts a process or calls foreign code always runs again. `--no-cache` turns it off.

Item 7 in [BLOOD.md](BLOOD.md) proposes caching results per definition. Silk's version answers its hardest question, which is how to know what a test depends on: **record it while the test runs** instead of working it out from the source.

In Nomen this would build on two existing parts: `--trace`, which already marks function entry, and the test runner. The smaller first step is per file: hash the source of every module a test file imports, and skip the file if nothing changed and its last run passed. That is a small job, but it only helps projects whose tests are spread over several files. The per-function version needs a stable hash of a checked function, which Nomen doesn't have.

Print `cached` beside each skipped test, never just "passed".

### 2. Read C headers (large)

`import c "mylib.h" as clib` makes the header's structs, enums, functions and simple constants available, with every imported function marked unsafe. Editing the header rebuilds what uses it.

Nomen's `foreign func` asks you to retype each declaration, and a mistake there is a crash rather than an error. Building a C parser into the compiler, as Silk did, is out of proportion. A separate command is more realistic: `nomen bind sqlite3.h` would ask `clang` for the header's syntax tree as JSON (`-Xclang -ast-dump=json`) and write a `.nm` file of `foreign func` lines to review and commit. Nomen already requires `clang`. The output is ordinary source, so nothing else changes.

Ownership can't be read from a header, so the tool should leave a comment on every pointer it couldn't classify. See [docs/INTEROP.md](../INTEROP.md) for the opposite direction, calling Nomen from C.

### 3. Show where an error came from (small to medium)

When an error passes up through several functions, Silk records the file and line of each step in a small fixed buffer (16 entries per thread), written only on the failure path.

Nomen's `!` passes an error up without a trace, so an error printed in `main` doesn't say which call produced it. The same buffer could be filled at each `!` in debug builds and printed when an error reaches the top of `main` or fails a test. The success path costs nothing. It must be cleared when a `catch` handles the error, or the next failure prints stale lines.

### 4. Numbered promises, each with a test (small)

The table in `docs/invariants.md` pairs each rule with the test that guards it. Nomen has the same kind of promises spread over docs/MEMORY.md, docs/ASYNC.md and AGENTS.md. This fits the ownership rule list suggested in [BLOOD.md](./BLOOD.md) in this folder; do them together.

## Not worth adapting

- **Several error types in one signature.** It needs its own type-level sets and names for "the rest of the errors". A Nomen enum with a case per source does the job, with an exhaustive `match`.
- **Lazy effects and `run`.** Two kinds of function, and combinator chains to join them. This is the colouring that [docs/ASYNC.md](../ASYNC.md) rejects.
- **Written lifetimes and explicit allocators.** Nomen avoids both on purpose.
- **Overlaying C syntax.** Older C forms still work "during transition", which leaves two ways to write many things.

## Evidence and gaps

- Read: README, the effect rows guide, about half of the invariants document, the compiler guide in part, and three example programs. Silk was not run.
- The invariants document is dense and written for its maintainers. I may have missed a rule on value constraints; I found none.
- There is no rebuild-speed claim to report: the README describes a benchmark against `clang` and Rust but gives no results.
- Interfaces have limits the README doesn't mention: generic implementations such as `impl<T> Display for Set<T>` are ruled out for now.
