# Nomen Testing

> **The design, as it was made for 0.19.** The files and tests that this names were those of a compiler in TypeScript, and are
> gone. [SPEC.md](../SPEC.md) says what the language does now, and the compiler is in [`compiler/`](../compiler/README.md).

A built-in test runner for Nomen, invoked with `nomen test`. It discovers
`*.test.nm` files, generates a harness that drives each `pub func` declared in
them, compiles + links + runs the resulting program, and renders vitest-style
output from the records the binary streams back over stdout.

This document is the design spec for the feature. The runtime half lives in
[`core/System/Test/Test.nm`](core/System/Test/Test.nm) (the `Tester` class); the compile
half lives in [`cli/src/test.ts`](cli/src/test.ts) and
[`cli/src/bench_loop.nm`](cli/src/bench_loop.nm).

## Goals

- **Tests live next to source, not inside it.** A `*.test.nm` file is ordinary
  Nomen source; no new syntax or magic attributes.
- **Zero new language features.** The harness is generated Nomen code appended
  to the test file, compiled by the existing pipeline. The only special-case is
  `Tester` being auto-resolved by `import System` (see
  [Library Resolution](#library-resolution)).
- **A real assertion object.** `Tester` records pass/fail counts, short-circuits
  the remaining asserts in a test after the first failure (one root cause =
  one failure), and exposes `has_failed` so a test can bail out of expensive
  follow-up work itself.
- **Benchmarks with real statistics** — min / median / mean / max / stddev over
  a sample set — reported alongside tests.
- **Vitest-style output** so the runner feels familiar.

## Test file conventions

A test file is any file matching `*.test.nm`. The runner discovers them
recursively under the target folder (default: the cwd), skipping `build/` and
`node_modules/`.

A test file declares zero or more test functions and zero or more benchmark
functions, distinguished by signature:

```nomen
import System
import System::Test

// Any `pub func` taking `(ref Tester t)` is a test. The `ref` is required so
// the tester can record results.
pub func test_add = (ref Tester t) {
	const result = add(1, 1)
	t.expect(result == 2, "1 + 1 should be 2")
}

// A test function whose body calls `t.bench(...)` / `t.bench_n(...)` is a
// benchmark. The runner detects the call and drives the timing loop itself.
pub func bench_add = (ref Tester t) {
	t.bench("add", add_once)
}
```

Any other function is a helper that the tests can call. The compiler reports a
function that looks like a test but can't run as one (see below), so a test is
never skipped silently.

### Discovery rules

- A **test function** is a file-scope `pub func <name> = (ref Tester t)`. The
  parameter can have any name.
- A function in a `*.test.nm` file that **looks like a test but isn't** is an
  error (`test_function_signature`): a `pub` function named `test_…` or
  `bench_…`, or taking only a `Tester`, that has other parameters, a result or
  type parameters, or whose `Tester` isn't a `ref`. So is a `test_…` function
  that would run if it were `pub`, and a `pub` `test_…` method that takes a
  `Tester`. If it's a helper, remove `pub` or rename it.
- A **benchmark function** is a test function whose body contains a
  `t.bench("label", target)` or `t.bench_n("label", target, n)` call. The
  runner extracts `label`, `target` (a named, nullary function reference), and
  the optional sample count `n`. Only the **first** `t.bench(...)` call in a
  function is timed; a function that wants multiple benchmarks should be split
  into several `pub func`s. A benchmark function is excluded from the plain
  test list so it isn't run twice.

## The `Tester` API

`Tester` is defined in [`core/System/Test/Test.nm`](core/System/Test/Test.nm). Every test
function receives one by reference.

### Assertions

```nomen
t.expect(condition, message)   // pass/fail; no-op once this test has failed
t.equal(actual, expected)      // like expect, but shows both when they differ
t.equal(actual, expected, message) // the same, with a message before them
t.expect_panic(message)        // the rest of the test panics with this message
t.expect_error(code, message)  // this code doesn't compile
t.fail(message)                // unconditional failure (e.g. an unreachable branch)
t.assert(value, message)       // assert a nullable holds a value (see below)
```

- `expect` is the workhorse: it increments `passed` on truthy, records a
  failure otherwise.
- `equal` needs a type with `==` and `to_string`: a number, `bool`, `char`,
  `string`, or a struct or enum that is `Equatable` and `Stringable`. It reports
  `got 3, expected 2`, or `the owner: got "Bob", expected "Ann"` with a message.
  Strings are quoted and line breaks in them are written `\n`, so that a stray space
  shows and the record stays on one line.
- A test that ends without running any check fails: `nothing was checked`. A test that
  only calls `t.fail` on a bad path needs a `t.expect` for the good one. Benchmarks are
  exempt.
- After the first failure in a test, `has_failed` is set and every later
  `expect` / `equal` / `fail` / `assert` / `bench` in **that test** is a no-op. The next
  test resets `has_failed`. This keeps a single root cause from spamming a
  cascade of follow-on failures.
- `t.has_failed` is public — read it to skip expensive post-mortem work:
  ```nomen
  if t.has_failed {
  	return
  }
  ```

### `expect_panic`

A panic ends the process, so a test that panics as it said it would ends the test binary.
The runner checks the message, records the result, and starts the binary again with one
argument for each test already run, which makes the harness skip those. The harness puts
tests that call `expect_panic` first, so the others share the last process. Checks
before the panic count as usual. A crash (a signal) isn't a panic, and still fails the file.

### `expect_error`

The runner compiles the code along with the file: it reads each `t.expect_error` call from
the source, so both arguments must be plain string literals (no `\{…}`) in the test itself,
not in a helper. The code becomes the body of a function at the end of the file, so it can
use whatever the file declares or imports. All of a file's snippets are checked in one
extra pass; one that doesn't parse, or doesn't give its error, is then checked by itself.
The second argument matches part of an error's message, or its whole code
(`t.expect_error("missing()", "function_not_found")`); `""` accepts any error.

### `assert` (nullable is-not-null)

`assert` checks that a nullable value holds a value. It has one overload per
nullable primitive: `int?`, `uint?`, `int64?`, `uint64?`, `int8?`, `uint8?`,
`float?`, `bool?`, `char?`, `string?`. For a nullable struct (`Point?`), write
`t.expect(p != null, "...")`.

### Benchmarks

```nomen
func add_once = () {
	const _ = add(1, 1)
}

pub func bench_add = (ref Tester t) {
	t.bench("add", add_once)          // default 1000 samples
	t.bench_n("add slow", add_once, 50) // exactly 50 samples
}
```

**Why a named function and not an inline lambda?** Nomen cannot store or call a
function pointer from a parameter (the C backend has no way to emit it), so
`t.bench` only _captures_ the label and sample count. The runner detects the
`target` name statically from the call site, generates a dedicated timing loop
(`bench_loop_<name>`) that calls `target` directly, and reports the result back
through `t.record_bench(...)`. The `func () body` parameter exists purely for
type-checking — it is never invoked through the parameter.

Each benchmark warms up (8 untimed calls), then times `target` once per sample,
sorts the samples, and computes min / median / mean / max / stddev. Samples are
capped at 4096 to keep the on-device sort bounded.

## The `nomen test` command

```bash
nomen test                  # run every *.test.nm under the cwd
nomen test --in src         # run every *.test.nm under src/
nomen test --filter list    # only files whose project-relative path matches /list/
nomen test --arch c         # use the C backend instead of AArch64
nomen test --release        # optimized builds — meaningful t.bench numbers
```

| Option      | Description                                                                     |
| ----------- | ------------------------------------------------------------------------------- |
| `--in`      | Folder to search for `*.test.nm`. Defaults to the cwd.                          |
| `--filter`  | Regex; only files whose project-relative path matches are run.                  |
| `--arch`    | `aarch64` (default) or `c`.                                                     |
| `--lib`     | Path to the `System` library folder (auto-resolved from the target by default). |
| `--release` | Optimized builds (see [`--release`](CLI.md)); default is unoptimized.           |

Files are compiled in a worker pool (at most `--jobs` at once, capped by
memory as well as cores — a large compile peaks around 2.5 GB) and each file's
binary runs in its own process, so the latency-bound clang/link/run steps
overlap across files. Each file is an independent program: parse + check +
build + link with `clang` + execute.

### Shared System library object

A suite of many files, or of large programs, does not recompile the System
library into every test binary. `nomen test` builds one canonical System
translation unit once — per arch and `--audit`/`--release` configuration —
into a cached object under the OS temp dir (`nomen-cache/syslib-<hash>/`,
keyed by the library source, the compiler and the flags), then builds each
test file as a user TU and links the cached object. The canonical build costs
more than a single small test file's compile, so small suites keep compiling
one TU per file; the split is used once a suite is large (many files or large
summed source) or the object is already cached. A file that links GUI/ObjC
code or shadows a System type falls back to the single-TU compile too. On a
warm cache a single small aarch64 test file compiled about 2× faster in the
split than as a whole TU.

### Exit code

`nomen test` exits **`1`** if any test fails or any file fails to build, and
**`0`** otherwise, so it can gate CI. A folder with no test files exits `0`; a
path that doesn't exist, or a file that isn't `*.test.nm`, exits `1`. `run`,
`build` and `check` also exit `1` on compile errors; otherwise `run` exits with
the program's own status.

### Build output

Each test file's artifacts land in a `build/` folder next to the file, named
after the file stem (e.g. `calc.test.nm` → `build/calc.test.s`,
`build/calc.test`). These are intermediate and may be deleted.

## Harness generation

For each file the runner:

1. Reads the source and extracts the test and benchmark functions.
2. Concatenates the file's source with a generated `main` (and, per benchmark,
   a generated `bench_loop_<name>` timing function from
   [`bench_loop.nm`](cli/src/bench_loop.nm)).
3. Parses + checks + builds the combined program (as a user TU against the
   cached System object when the suite uses the split build — see above).
4. Links with `clang` and executes it, capturing stdout.
5. Parses the [record protocol](#record-protocol) the binary emits and renders
   the result.

The generated `main` is:

```nomen
import System
import System::Test

pub func main = () {
	var Tester t = Tester()
	t.begin_test("test_add")
	test_add(ref t)
	t.end_test()
	// ...one begin/end pair per test...
	bench_add(ref t)
	if t.bench_pending {
		bench_loop_bench_add(ref t)
	}
}
```

`begin_test` / `end_test` bracket each test with timing and emit its `done`
record; the benchmark functions set `bench_pending`, and `main` responds by
calling the matching `bench_loop_*`.

## Record protocol

The test binary and the runner communicate over stdout using one-line,
machine-readable records. Every record line begins with the literal prefix
`\nomen|` (a backslash followed by `nomen|` — Nomen strings don't process `\n`
as an escape, so the backslash is literal, which keeps records off the same
lines as ordinary `Console.write_line` output). Fields are `|`-separated:

```
\nomen|start|<test>
\nomen|fail|<test>|<message>
\nomen|leaks|<test>|<n>
\nomen|done|<test>|<passed>|<failed>|<ns>
\nomen|expect_panic|<test>|<message>
\nomen|expect_error|<test>|<code, on one line>
\nomen|bench|<label>|<n>|<min>|<median>|<max>|<mean>|<stddev>
```

`<message>` may itself contain `|` — the runner only splits fields up to the
fixed arity of each record kind, so the remainder is taken verbatim. Anything a
test prints that does not start with `\nomen|` is forwarded verbatim and shown
beneath the file when it fails.

The `leaks` record is emitted by the generated harness when a test's
malloc/free balance grew while it ran (`--audit` runs): the harness snapshots
`Tester.audit_count()` before the test and diffs it after, so a leak is
attributed to the test that leaked instead of one file-level exit-time count.
Allocations leaked outside any test (harness/setup/teardown) still show in the
file's exit-time `LEAK:` total with no `leaks` record to blame.

## Audit findings

`--audit` builds route every allocation through `audit_runtime.c`
(`src/audit_runtime.c`), which prints one line per finding at exit; either line
fails the file.

- `LEAK: N allocation(s)` — N wrapped blocks were never reclaimed.
- `AUDIT-STALE-FREE: N pointer(s) freed that were not live audit allocations` —
  N frees matched no live block: a foreign address (a libc allocation, a
  pool/BSS/rodata pointer) or one that had already been freed. Each wrapped
  block carries a header, so these are detected rather than passed to `free`,
  which used to abort inside the allocator (`malloc assertion "main_address"
  failed`) with nothing to say which pointer was at fault. A stale free also
  leaves the allocation count alone — an unmatched free is not evidence that a
  live block was reclaimed.

Because the audit mode decides whether generated code calls the wrappers or
libc directly, a build's halves must agree on it: the precompiled System object
is prebuilt per mode and a user TU links the matching one. Mixing them made the
same allocation allocated by one allocator and freed by the other, so the count
drifted from the allocator's real state and an invalid free looked like ordinary
teardown.

## Output format

The runner mimics vitest's summary style. Per file:

```
 ✓ src/math/add.test.nm (3 tests) 12ms
 ✓ src/text/trim.test.nm (14 tests) 7ms
 ✗ src/events/keyboard.test.nm (1 test) 9ms
   ✗ test_key_down expects key code (1 passed, 1 failed)
   ❯ keyboard input was empty
   ⏱ parse_keys (n=1000) min 412ns median 480ns mean 502ns max 2.1µs ± 78ns
```

And a trailing summary:

```
 Files  3 1 failed (3)
 Tests  18 1 failed (17 passed, 1 failed)
 Time   78.04s
```

A file that fails to parse/build is reported as a build failure with the
compiler errors inline; a file whose binary crashes is reported with whatever
records it managed to emit plus a crash notice.

## Library resolution

The generated `main` only carries `import System`. For that to resolve
`Tester`, the compiler's `BASE_TYPES` list (in
[`src/parse.ts`](src/parse.ts)) includes `Tester`, so a plain `import System`
pulls in `Test.nm`'s source the same way it pulls in `List` or `Console`. Test
files conventionally also `import System::Test` for editor/source-map purposes;
the dependency walker deduplicates the source either way.

The `System` library itself is located by walking up from the target folder
looking for a `package.jsonc` whose package is (or imports) `System`, or a
`core/` layout with a `System` subfolder — mirroring the `run`/`build` library
resolution.
