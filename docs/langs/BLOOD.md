# Blood

What [Blood](https://blood-lang.org/) does differently from Nomen, and what is
worth taking from it. Written 2026-12-23 against Blood 0.0.19; updated
2026-12-25 against 0.0.22 (`c953354`) and Nomen `213c5d78c`.

Repo: <https://github.com/anomalyco/blood> | 9,718 stars, created 2026-12-12 |
MIT | Written in Blood (GitHub labels it C)

**Sources.** Blood's site, README, agent skill, guides, ownership rules, security
policy and package READMEs. Apart from the five benchmarks at the end, Blood was
not run, so its behaviour and speed figures below are its own claims. Statements
about Nomen come from SPEC.md, `docs/` and `core/`; the ones marked _(ran)_ were
checked by running a program when this was first written, on 2026-12-23.

## Summary

The two languages have the same base: ownership without a garbage collector or
lifetime annotations, borrow by default, structured concurrency, errors as
values, compile-time derives, a native UI library.

They differ in what they put on top:

- **Blood bets on testing and feedback speed.** Functions declare the outside
  services they use, so tests can swap them. Tests get random input, shrinking,
  replay and simulated time. Checks and test results are cached per definition.
- **Nomen bets on static proof.** Index bounds, divisors and field effects are
  proved at compile time, where Blood falls back to a runtime trap.

What to take, in order:

| #   | Idea                                                   | Effort | Why                                                         |
| --- | ------------------------------------------------------ | ------ | ----------------------------------------------------------- |
| 1   | Property tests with shrinking and replay               | M      | Mostly library work; no new syntax                          |
| 2   | Virtual time and a deterministic scheduler for tests   | M      | Makes concurrency tests exact instead of timing-based       |
| 3   | Constraints that feed `match` exhaustiveness **Done.** | S      | A `match` that covers a known range needs no fallback arm   |
| 4   | Named constrained types (`type Month = …`) **Done.**   | M      | Stops the same constraint being repeated in every signature |
| 5   | Capability limits on dependencies                      | M      | A dependency can do anything today, including call C        |
| 6   | Declared services (`needs` / `provide`)                | L      | The largest idea; do a design first                         |
| 7   | Caching checks and test results                        | L      | Biggest day-to-day gain, but a compiler architecture change |

As of 2026-12-27, items 3 and 4 are done and the others haven't been started. Items 1 to 4 are
also in the ranking across all languages in [SUMMARY.md](SUMMARY.md). Smaller
items are listed [further down](#smaller-things-worth-taking). So is
[what Blood's users ask for](#what-bloods-users-ask-for).

## Status of Blood

- The GitHub repository was created on 2026-12-12 and describes itself as
  "early pre-alpha", with no backward compatibility before 1.0.
- It is self-hosted, compiles through Clang/LLVM, and targets macOS arm64,
  Linux x86-64 and arm64, WebAssembly, and Windows (experimental).
- The README puts Blood's own code at 3.6 million lines. The repository holds
  the compiler, the standard library and a large set of packages (SQL, HTTP,
  TLS, UI, compression, PDF and more).
- Its security policy says the ownership checker "still accepts some unsafe
  programs". Its cryptography and TLS are unaudited.
- It does not accept outside pull requests.

So treat it as a source of ideas, not as evidence that they hold up over time.

## Side by side

| Area               | Blood                                                           | Nomen                                                             |
| ------------------ | --------------------------------------------------------------- | ----------------------------------------------------------------- |
| Backends           | LLVM through Clang, its own dev backends, WebAssembly           | Own AArch64 assembly, C, JavaScript                               |
| Default parameter  | Read borrow; `mut` and `move`                                   | Read borrow; `ref` and `mv`                                       |
| Locals             | `let` is mutable                                                | `const` / `var`                                                   |
| Implicit moves     | A local's last use moves it                                     | A named owner needs `mv` or `.copy()`                             |
| Borrowed returns   | `-> view str`; sources inferred, optional `from { a, b }` limit | `out view string`, `ref out T`                                    |
| Mutation effects   | A `mut` call conflicts only with the places the callee changes  | Declared: `ref self { data }`, checked against the body           |
| Must-use values    | `linear` types must be consumed exactly once                    | `checked` enums can't be discarded; `#destroy` cleans up          |
| Cleanup            | `defer` / `errdefer`                                            | `#destroy` only                                                   |
| Index bounds       | `v[i]` traps; the compiler removes checks it can prove          | `.at(i)` must be proved at compile time                           |
| Division by zero   | Traps                                                           | Must be proved non-zero at compile time                           |
| Integer overflow   | Traps in every build; `@overflow(wrap)` opts out                | Wraps silently                                                    |
| Value rules        | `type Month = u8 where …`                                       | Constraints on parameters, fields and variables                   |
| Function contracts | `requires` / `ensures`, checked at run time                     | Parameter constraints and `out:` effects, checked at compile time |
| Errors             | `fails { E }`, `?`, `??`, `try` / `catch`                       | `T ! E`, postfix `!`, `!!`, `try` / `catch`                       |
| Outside effects    | `needs { Fs, Clock }`, supplied by `provide { … }`              | Not visible in signatures                                         |
| Closures           | One that captures can only be passed directly as an argument    | Can be stored and can own captures                                |
| Concurrency        | `scope`, `fork`, `all`, `race`, `race_ok`, `max_concurrency`    | `async { }`, `Task.all`, `Task.race`, `Task.any`, `timeout`       |
| Unsafe code        | `std`, the compiler and local packages that declare `ffi`       | System library only; any code may declare a `foreign func`        |
| Compile-time code  | `@derive` calls a Blood function                                | `#if` / `#for` / `META`, attributes; no compile-time calls        |
| Operator overloads | Only `==` and ordering                                          | Arithmetic as well                                                |
| UI                 | Draws its own controls on the GPU; `draw(state)` + `on(msg)`    | Native AppKit controls                                            |
| Tests              | `test "…" { }`, random input, fuzzing, model checking           | `pub func test_x = (ref Tester t)`, benchmarks, leak audit        |

## Where Nomen is ahead

Don't trade these away.

- **Proof instead of traps.** `xs.at(i)`, `a / b` and user constraints are
  settled at compile time. Blood's `requires` and `ensures` are runtime checks;
  its security policy says "They are not proofs". A constraint in Nomen is part
  of the signature and costs nothing at run time.
- **Length effects.** `out: self.length += 1` lets a caller keep facts across a
  call. Nothing in the Blood docs I read lets a signature state this.
- **Storable closures.** In Blood, only a closure that captures nothing and can't
  fail may be kept in a local or a field. Event handlers usually capture, so
  ordinary handler registration is ruled out for now. Its rules call this
  "not yet", with a design written down.
- **Visible ownership transfer.** Blood moves on last use, and some of its
  shortest method names (`Vec.get`, `Map.get`) clone silently; its docs have a
  section warning about it. Nomen makes both visible.
- **Real platform controls,** rather than redrawn ones.

One idea Nomen shares with Blood already works: a function that returns a view
of either of two inputs needs no annotation. The site's `longer(x, y)` example
compiles and runs in Nomen _(ran)_.

## Fixed: a hole on our side

Comparing the two bounds-checking models turned up a memory-safety bug in
Nomen. The checker read a loop body once, using what it knew before the first
pass, so this compiled and read past the end of the array _(ran)_:

```nomen
import System

pub func main = () {
	const xs = [1, 2, 3]
	var count = 0
	var m = 10
	while m > 0 {
		Console.write_line("\{xs.at(count)}")   // now an error: 'count' changes in this loop
		count += 1
		m -= 1
	}
}
```

It is fixed by the commit "check loop bodies for every pass". The program above
is now rejected, as are versions that change the index in a nested loop, through
a `ref` call or in a struct field, and one that shrinks a list with `pop()`
_(ran)_. `while count < xs.length` still checks.

One lesson from Blood still applies to the prover: when it can't prove a check,
the check stays in the program. Nomen has no such net, because `.at()` does no
runtime check, so any mistake in the prover is a memory-safety bug. A debug or
`--audit` build that keeps the bounds checks anyway would catch the next one.
The next ones have since turned up: [SUMMARY.md](SUMMARY.md#bugs-found-in-nomen)
lists them.

## 1. Property tests with shrinking and replay

**Blood.** A test can take a random source. On failure the runner searches for a
smaller failing input and prints a token that replays it:

```rust
test "all rows fit on the pages" (seed: u64, mut random: std.Tape) {
    let rows = random.pick(1000)
    assert page_count(rows) * 25 >= rows
}
```

The README's example shrinks a failure from 535 rows to 1. The design that
makes this cheap is the _tape_: every random choice is recorded as a number in
a list, and shrinking edits the list and re-runs the test. No type needs its own
shrinking code.

**Nomen today.** `nomen test` runs plain functions. `Random` accepts a seed, but
nothing records, shrinks or replays.

**Take it.** This fits the current runner with no new syntax. A test function
with a second parameter is a property test:

```nomen
pub func test_pages = (ref Tester t, ref Tape tape) {
	const rows = tape.pick(1000)
	t.expect(page_count(rows) * 25 >= rows, "all rows fit")
}
```

- `Tape` lives in `System::Test`: `pick(n)`, `range(lo, hi)`, `bool()`, and
  `draw<T>()` built on `META` reflection over fields and enum cases.
- The harness runs a fixed set of seeds, then shrinks the tape on failure.
- Print a replay token, and accept `nomen test --replay <token>`.
- A crash ends the test process, so shrinking has to be driven from the CLI,
  one process per attempt, or limited to `expect` failures at first.

It would pay off inside this repo straight away: `BigInt`, `Json`, `Regex`,
`Map`, `Base64` and `Utf8` all have round-trip or compare-with-a-simple-version
properties, and the C and AArch64 backends can be compared on the same tape.

## 2. Virtual time and deterministic scheduling

**Blood.** `provide { std.tasks.Tasks.Deterministic }` runs tasks on a
single-threaded scheduler with simulated time. The site's race example asserts
that a cancelled request finished cleaning up at exactly 20 ms, and no real time
passes.

**Nomen today.** `Coroutine.set_cooperative` already gives a single-threaded
mode, but sleeps and timeouts use the real clock. The planned `Runtime` trait
([ASYNC.md](../ASYNC.md), roadmap) is not built.

**Take it.** Add a test mode where the scheduler owns the clock: when every
coroutine is parked, jump to the next timer instead of waiting. `Task.sleep_ms`,
`async(timeout = N)` and `Time.now_ms` all read that clock. Then:

- cancellation, timeout and `Task.race` tests become exact and instant;
- a seed can choose which ready task runs next, so an ordering bug can be
  replayed;
- "every task is parked and no timer is pending" is a deadlock, and can be
  reported at once.

It is also a good reason to build the `Runtime` trait, and it works without
item 6. Code on real `Thread`s stays outside it.

## 3. Constraints should feed `match`

**Blood.** `Month` is `u8 where self >= 1 && self <= 12`, and a match covering 1
to 12 needs no fallback arm.

**Nomen now.** Done (2026-12-27), for integers whose lower and upper bounds are
known from a constraint, a guard or their type:

```nomen
type Month = uint8: self >= 1 && self <= 12

func quarter = (Month m, out string) {
	return match m {
		case 1..=3 -> "Q1"
		case 4..=6 -> "Q2"
		case 7..=9 -> "Q3"
		case 10..=12 -> "Q4"
	}
}
```

An arm wholly outside the range isn't reported as unreachable.

## 4. Named constrained types

**Blood.** `type Month = u8 where self >= 1 && self <= 12`. A literal outside the
range is a compile error, a guard proves a runtime value, `Month(n)` traps, and
`Month.check(n)` returns an `Option`. The compiler also uses the spare values:
`Option<Month>` is one byte, where `Option<u8>` is two.

**Nomen now.** Done (2026-12-27), as a name for a constraint the checker already
proves:

```nomen
type Month = uint8: self >= 1 && self <= 12

func quarter = (Month m, out string) { ... }
const m = Month.check(n) ?? return              // the runtime path: Month?
```

- It expands to the base type plus the constraint, so the existing proof code
  does the work.
- A `Month` read from a parameter, field, variable or result carries its facts.
- There is no trapping `Month(n)`; it goes against "prove it or handle it".
- `List<Month>` proves each value put in (2026-12-28). An element takes 16 bytes for
  now; see [FOLLOWUP.md](../../FOLLOWUP.md).
- The smaller nullable layout could come later. It relates to the FOLLOWUP entry
  on sub-word nullable scalars.

**A `Length` for the library.** `type Length = int: self >= 0` would replace 34
constraints in `core/System`, 17 of them fields. It isn't worth it: the fields already
give the same fact, each saving is a few characters, and 78 more constraints are
indexes, which also need `< self.length` or `< self.cap`. A named type can't say that,
since it can't name a container. A form that could (`type Index(n) = int: self >= 0 &&
self < n`) would only shorten a parameter. It would earn its place on stored indexes,
such as a graph's edges, which is [GOOSE.md](GOOSE.md) item 1 and needs a container
that never shrinks.

## 5. Capability limits on dependencies

**Blood.** A fetched package gets no file, network, process, environment or
clock access, and can't call C, unless the root manifest allows it:

```
Dep { name: "http", source: .Blood, caps: [.Clock, .Net] }
Grant { via: ["http", "tls"], caps: [.Fs] }
```

`blood pkg add` prints the lines to paste. A new request in an update needs a new
grant, so a formatting library that suddenly wants the network is caught.

Its guide states two limits. A package in your own workspace that sets no `caps`
may use everything, and `caps` doesn't cover a service the caller passes in. A
package allowed to run native code has all of the program's privileges.

**Nomen today.** Raw blocks and pointers are locked to the System library, which
is a stronger starting point than most languages have. But a `foreign func` can
be declared anywhere, and it "run[s] native code, outside the compiler's memory
checks" (SPEC). A function typed `(int x, out int)` can read an environment
variable through C and write a file, with nothing in its signature or the
manifest to say so _(ran)_.

**Take it, in two steps:**

1. **Foreign functions.** Reject `foreign func` in a dependency unless its entry
   in `package.jsonc` has `"foreign": true`. This is small, and the resolver
   already knows which package a declaration belongs to.
2. **System access.** Tag the System entry points (`File`, `Directory`, `Tcp`,
   `Http`, `Process`, `Env`) with a capability, work out what each dependency
   reaches, and compare it with a `"capabilities"` list. Record the result in
   `package.lock.jsonc` so `nomen update` can report any change.

The gap has widened slightly since this was written: the C backend can now call
foreign functions that no header declares (`481bd4574`).

Neither step needs new syntax or signature changes. Do this while there are few
packages; adding it later would break them.

## 6. Declared services: `needs` and `provide`

**Blood.** This is its central idea:

```rust
fn save_note(path: str, body: [u8]) -> u64
    needs { std.sys.Fs, std.sys.Clock }
    fails { std.sys.IoError } { ... }

test "a failed save keeps the original note" {
    provide { std.sim.SimDisk, std.sys.SimFs, std.sys.Clock.Fixed } {
        std.sys.Fs.write("/note", b"first")?
        std.sim.Disk.faults(.{ eio_at: 2, space: 0 })
        ...
    }
}
```

The signature says what the function touches, and a test replaces the disk with
one that fails on the second write. The README says service calls are resolved at
compile time, so there should be no dispatch cost.

**Nomen today.** Nothing equivalent. docs/CODE_REVIEW.md lists declared
capability effects as "to look into later", with open questions.

**For it:** it suits the existing principle that the signature is the contract
(`out:` effects, `ref self { data }`), and it gives tests a way to reach errors
that are otherwise hard to cause.

**Against it:** every caller up the chain has to list the service. That is the
function colouring docs/ASYNC.md rejects for `async`. It also needs answers for
closures, traits and generics. Blood's guide has long lists of rules for layers,
forwarding, bundles and default wiring, which is a warning about where this goes.

**Suggestion:** don't copy it whole. Start with what needs no new signatures:

- Item 5's analysis already computes which capabilities each function reaches.
  Show that in hover and `nomen docs`.
- Let tests swap the implementation behind `File` and `Time` for the whole test
  process: an in-memory file system, a fixed clock, and "fail the Nth write".
  Each test file already runs in its own process.

If that proves useful, write a design for declared effects that answers the
CODE_REVIEW questions. Blood's answers, for reference: effects are spelled out
rather than inferred; callbacks forward errors through a type parameter; tests
can swap in fixed clocks and random sources; and `main` is where access is
granted.

## 7. Caching checks and test results

**Blood.** Compiler results are kept per definition in a local store. Editing a
body rechecks that function; changing a signature also rechecks direct callers.
`blood test` skips tests whose code can't have changed. The README claims about
0.2 seconds to check a one-line change in 3.6 million lines.

**Nomen today.** The System library's object code is cached, but source is
parsed and checked from scratch. `nomen check` on a 13-line file takes about 2
seconds with the installed 0.17.4 _(ran)_, so nearly all of that is fixed cost.

**Take it in stages,** each useful alone:

1. **Skip unchanged test files.** Key each `*.test.nm` result on a hash of the
   sources it uses, the compiler and the flags. `nomen test` already keys the
   System object this way. A `--force` flag reruns everything.
2. **Cache the checked System library.** Measure first how much of the 2 seconds
   it accounts for.
3. **Per-definition results.** Nomen is well placed: signatures are complete
   (ownership, errors, effects, constraints), so a body change can't affect
   callers. The exceptions are inferred facts such as the derived `{}` set, and
   generics, which are checked per instantiation. This is a large change to a
   checker built around mutable status objects.

Blood has a cost here that Nomen avoids. It infers what a function's result
points into and what the function changes, so editing a body can make a caller
fail. Nomen declares those facts (`ref self { data }`, `ref out T`) and checks
the body against them, so the error stays in the function that was edited. Keep
that in mind when anyone proposes inferring more.

## Smaller things worth taking

- **A one-page rule list for ownership.** [Blood's](https://github.com/anomalyco/blood/blob/HEAD/docs/features/ownership-spec.md)
  has sixteen short numbered rules. Each links to a program that compiles or one
  that is refused, with its error code, and rule 15 is marked as not built.
  Nomen's rules are spread across SPEC.md and `docs/MEMORY.md`. The same page
  here, with its programs kept as tests in `test/spec/`, would suit the site and
  `NOMEN_AGENTS.md`. It needs no compiler change, and rules that are hard to
  state are usually hard to follow.
- **`defer` / `errdefer`.** Already in CODE_REVIEW Tier 2. Blood's rules are a
  good starting point: runs in reverse order on every structured exit; `errdefer`
  runs only on failure and can't itself fail; jumping out of one is an error.
- **A concurrency limit on a task block.** `scope(max_concurrency = 2)` maps to
  `async(limit = 2) { }`, next to the existing `timeout`. It replaces a
  hand-written semaphore.
- **Failure cancels siblings.** In Blood's `all { }`, one failure cancels the
  rest and waits for their cleanup. docs/ASYNC.md has this as an open, opt-in
  idea; Blood is a second data point for it.
- **A seeded map for untrusted keys.** Nomen's string hash has no random seed, so
  someone who chooses the keys can force collisions. `HttpServer` makes that
  reachable. Blood keeps the fast default and offers `SecureMap`.
- **Checked arithmetic methods.** Nomen wraps silently with no alternative. Traps
  everywhere would cost speed and contradict the spec, but `checked_add` (returns
  `int?`) and an explicit `wrapping_add` are cheap. Wrapping also matters to the
  constraint system: `i + 1 > i` is false at the maximum value.
- **Allocation budgets in tests.** `@budget(max_heap_allocs: 0)` fails a test that
  allocates. `Tester.audit_count()` tracks the live balance, so something like
  `t.expect_allocations(0, f)` needs a total count as well.
- **`nomen show` for agents.** `blood map --sig` and `blood show --callers` print
  signatures and callers without opening files. The language server has most of
  the data.
- **Test the agent guide.** Blood checks its skill's examples in CI and generates
  its library signatures from source; `blood guide <topic>` prints sections built
  into the binary. `nomen docs --json` already produces the signatures.
  `NOMEN_AGENTS.md` still says "There is no
  `throw`/`try`/`catch`", but SPEC documents `try / catch`: the drift this
  prevents.
- **`--version`.** `nomen --version` still fails with a stack trace _(ran again at
  `213c5d78c`)_.

## What Blood's users ask for

Kit Langton, who works on Blood, asked users for their
[favourite, least favourite and missing features](https://x.com/kitlangton/status/2137294726701490280).
I read 291 of the 383 replies on 2026-12-30. They are users' own accounts, many
written by their agents, and nothing in them was checked. The numbers in brackets
are items in [SUMMARY.md](SUMMARY.md).

New ideas, in the order I would take them:

- **Learn from known security bugs (51).** Go through published vulnerabilities in
  other HTTP servers and parsers, and add a test for each kind. It needs no
  language change, and `HttpServer`, `Json`, `Url` and the decompressors all read
  untrusted input.
- **Match the start of a list and keep the rest as a view (52).** With
  `[0x1f, 0x8b, flags, .. rest]`, the match proves the length, so parsers for files
  and network messages need fewer guards. [MECH.md](MECH.md) item 1 covers array
  patterns and suggests leaving `rest` out of a first version. This request is for
  parsers, where `rest` is the useful part.
- **A cost report per function (53).** Copies, allocations, stack and code size.
  Several people were caught out by costs the source doesn't show.
- **What changed, for review (54).** List only the functions whose signature,
  effects or constraints changed, ignoring formatting and local renames. It could
  share its comparison with the public API check (37).
- **Shrink a failing concurrency test (55).** Cut it down to the shortest sequence
  of events that still fails. This needs item 2 first.
- **Compare two versions of a function (56).** Run both on the same inputs and
  shrink the first difference into a test. It would also suit our own C and
  aarch64 backends.

They also say which existing ideas people want:

- A checked "never allocates" promise that shows the offending calls (26). At least
  three people asked for a form of it.
- Repeatable task order and simulated time (item 2, 19), among the features praised
  most.
- Test coverage (45), and limits on what a dependency can do (item 5).

And they bear on choices Nomen has made:

- **Silent copies** were a repeated complaint. Nomen rejects them for types that own
  memory, but a struct of plain values is still copied without a mark.
- **Capturing closures that can't be stored** shaped one person's whole app. Nomen's
  can be stored.
- **Compiler memory and disk use** hurt at scale. One user reported a 40 GB peak
  building 929,000 lines, another a 9.6 GB cache after four days. Both are worth
  measuring in the self-hosted compiler.

### Libraries they ask for

Blood's account also asked
[which first-party libraries to build first](https://x.com/blood_lang/status/2138027972590444895).
I read a little over 100 of the 183 replies on 2026-12-30; most only name a library. The
Nomen column comes from searching the library and docs, not from running anything.

| Often asked for                                              | Nomen                                                  |
| ------------------------------------------------------------ | ------------------------------------------------------ |
| GPU and graphics                                             | None                                                   |
| Networking: WebSocket, HTTP/2 and 3, TLS client certificates | HTTP, TCP and TLS, with an HTTPS server; none of those |
| Crypto and sign-in                                           | Ed25519, P-256, HMAC and scrypt; no JWT or OAuth       |
| Audio, video and FFmpeg                                      | None                                                   |
| Postgres or other database access                            | None                                                   |
| JSON, TOML and YAML read into types                          | JSON only                                              |

Worth taking:

- **Report every wrong value when decoding JSON,** each with its path, such as
  `user.age`. `json_decode_into` reports nothing today: a value the field can't hold
  is skipped and the field keeps its default, so bad input looks like good input.
- **WebSocket,** client and server, on top of the HTTP and TLS code.
- **A Postgres or SQLite package,** outside the standard library. It would also try
  out packages and `foreign func` on something real.
- **A panic that ends one task, not the process.** Several people want this for
  servers. In Nomen `panic` ends the program, so one bad request can stop an
  `HttpServer`. It needs a design first: what happens to the task's locks and
  owned values, and what its parent sees.

Leave GPU, audio and video to separate packages.

## Later, if at all

- **Model checking.** `pkg/verify` explores every state of a small model and
  prints the shortest path to a broken rule. It is an ordinary library, so
  `System::Test` could have one after item 1. The best first use is our own
  channel and scheduler protocols.
- **WebAssembly.** Useful for the site playground and for GUI-free libraries. The
  C backend plus Clang is the cheapest route.
- **Safe SIMD types.** `u8x32.load(data, pos)`, with the loop condition proving
  the bounds, fits our constraints well. A similar `while pos + 4 <= data.length`
  loop with `data.at(pos + 3)` already checks _(ran)_. Auto-vectorization covers
  the common cases for now.

## Not worth taking

- **Capturing closures that can't be stored.** It simplifies Blood's checker, but Nomen's
  handlers depend on storing them.
- **`let` as mutable by default,** and moving on last use. Both hide things Nomen
  shows on purpose.
- **Bounds and division traps as the normal path.** Nomen's
  compile-time proofs are the better default.
- **Services, layers and bundles as a complete system.** See item 6.
- **A self-drawn UI toolkit.** Different goal.
- **Everything in one repository.** Blood ships its own PDF, TLS and SQLite
  implementations. The agreed standard library order is a better use of time.

## About the speed claims

The site claims 2.37× ripgrep, 15× jq, 1.42× simdjson and more. These compare
whole programs or libraries, so they reflect the algorithms and SIMD work at
least as much as the language. The method is careful on paper: interleaved runs,
and outputs must match byte for byte before a time is recorded. I did not
reproduce any of those, and Blood's own WebAssembly README currently leaves its
speed numbers out until they are measured again.

I ported Blood's five small kernels to Nomen, Go, Zig and Rust, keeping its
algorithms, data layouts and sizes, and timed them beside its own Blood and C
versions. Run times in ms, on an Apple M2:

| Benchmark      | Nomen/A | Nomen/C | Blood |   C |  Go | Zig | Rust |
| -------------- | ------: | ------: | ----: | --: | --: | --: | ---: |
| binarytrees    |     307 |     295 |   314 | 264 | 371 | 266 |  268 |
| fannkuch-redux |     153 |     166 |   162 | 190 | 175 | 192 |  150 |
| mandelbrot     |     892 |     842 |   846 | 849 | 853 | 831 |  842 |
| nbody          |     129 |     139 |   131 | 136 | 217 | 130 |  130 |
| spectral-norm  |     221 |     222 |   226 | 292 | 293 | 224 |  226 |

Blood is in the same class as Zig and Rust, and it traps on integer overflow
where the others don't check. Nomen is level with it on spectral-norm and a
little ahead on binarytrees, though Blood uses less memory there (5.7 MB against
9.6 MB). Nomen's C backend is within 7% of it on the other three; its native
backend is level on nbody and 5% behind on mandelbrot. The programs, flags and
caveats are in the separate `nomen-blood` folder, not in `bench/`.

The practice is worth copying more than the numbers. `bench/` compares
small standard programs across languages. One real tool, such as a grep built on
`System::Text::Regex`, would exercise file reading, strings and the standard
library together, and would show where they are slow.

## Suggested order

1. Item 3, then item 1. Both are contained and useful alone.
2. The `foreign func` half of item 5, before more packages exist.
3. Item 2, together with the `Runtime` trait.
4. Item 7, stage 1.
5. Item 4.
6. A design document for item 6, using what items 2 and 5 teach.

The rule list and the smaller items can be done at any time.
