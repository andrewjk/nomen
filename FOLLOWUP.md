# Follow-ups

Problems and ideas that were noticed during other work and left for later: what was seen, where, and what is needed to pick it up.

Many were written down with 0.19 or before, whose compiler is gone. Each was looked at on 2027-01-02, and those that were about
that compiler are no longer here, but details can be out of date: try one before you work on it.

## `for ref x of` over user Enumerables

`for ref x of xs` and `ref x = xs.at(i)` bind the slot in place on the
System containers that conform to the internal `SlotBorrowable<T>` trait
(List, StableList, LinkedList, Tree, Graph; Map's `get_or_panic` through
`KeyBorrowable<K, V>`). A user `Enumerable` still rejects both: its `at` is
an ordinary call, and the traits are internal because `slot_ptr` hands out
a raw address. Letting a wrapper whose `at` returns an inner container's
element (`return self.items.at(i)`) borrow through to that container's slot
would need the checker to follow the `ref out T` return into the callee.

## Advisory parking-lint content (remaining)

The lint is scoped to fiber-reachable code; the deadlock-design
discussion settled its content:

- Baseline: flag park-capable calls (`Task.result`/`result_uint64`/`wait`,
  `Channel.receive`, `Mutex.lock`, `wait_for_io`-backed
  primitives) transitively reachable from a `Coroutine(...).start()` — shows
  the wait edges without judging them.
- Channel-end advisory (uses existing move/borrow tracking): when a
  receive-end flows into a nursery and no send on that channel is
  reachable inside the block, note "waits on a producer outside this
  block" — the join-before-communicate shape, as a hint.
- Explicitly advisory, never a rule: produce-inside /
  consume-after-the-brace must keep compiling, and timeout/race recovery
  choreography relies on cross-block sends.

## Caller-provided coroutine stacks

`Coroutine(...).start_on(buf)` was removed, as it never used the buffer. To have it again, for programs without a heap, two things
are needed first: a `var uint64[2048] stack` with no value has to have room, and a method has to be able to take any fixed-size
array and know its size in bytes.

## TextView.set_placeholder relies on AppKit's private KVC placeholder

`core/System/Controls/TextView.nm`, `set_placeholder`: AppKit has no public
NSTextView placeholder API, so the implementation goes through KVC
(`setValue:forKey:@"placeholderString"`). It draws correctly in a live window
on this macOS version, but two caveats:

- `cacheDisplayInRect:` (offscreen rendering, e.g. a screenshot-based test)
  does NOT draw the placeholder — the value round-trips through KVC but stays
  invisible. So placeholder rendering cannot be verified offscreen; only in a
  real window.
- Being private API surface, a future macOS could drop it entirely.

If that happens, the fallback is an NSTextField hint overlaid on the text
view (subview, pinned to the top edge via autoresizing mask, hidden through a
runtime-built `textDidChange:` delegate — same pattern as Container's
NomenResizeDelegate), plus an explicit visibility update in `set_text`.

## Generation-checked views for dynamic-removal safety

Dynamic removal (a removed todo's stale view — `demos/todo` deletes
controls at runtime) wants generation-checked views: reuse the
`WeakHandle` registry (pointer + generation slots, destroy bumps) so a
view whose owner is gone is detected at use instead of pointing at freed
state. Split out of the on_click work (2026-10-20).

## Borrowed-or-owned string fields need multi-source view returns

The allmark port wants node text fields like Zig's: a slice of the source
that allocates only when the text is decoded, unescaped or joined (Zig
parses the corpus in 0.25 ms, nomen C in 0.55 ms). In nomen that is
`content_start` / `content_len` plus an owned `content` per field, each
read sliced by hand. The ask was a System type (`SpanOrOwned`) holding a
`(start, len)` span into a buffer the user names or an owned `string`, with
`set_span`, `set_owned(mv string)`, `is_owned`, a read that takes the
buffer and returns a `view string`, and a teardown that frees only the
owned arm.

**It can't be written as library code today.** A body may return a slice
only of `self` (check_return_node.ts), though call sites now tie a returned
view to every argument, so that rule could be relaxed. The read returns from the buffer (span arm) or from
the field's own string (owned arm), so whichever one isn't `self` is a
view of a parameter and is rejected. That holds for a method on the
field, a method on the buffer's owner, and a free function.

**Tried and dropped (2026-12-08):** a `TextStore` that owned the source and
every owned piece, with copyable `TextRef`s (span or piece index) and a
`self`-rooted `read`. It checks, but it changes the design: owned text
lives until the store is destroyed, not freed per field. Worse for a
parser, `own` is a mutation of the store, so each allocation invalidates
every view from the store, the parser's view of the source included, in
the middle of a scan. Hand-rolled `(start, len)` doesn't have that problem.
It was no safer (a ref read against the wrong store is only a runtime
bounds panic) and likely no faster (a call, a branch and a bounds check per
read).

**Proposed design:** let a function declare that its returned view borrows
from several parameters, and have the call site treat the result as
borrowed from all of the matching arguments, so mutating or reassigning
any of them invalidates it. For example (syntax open):

```
pub func read = (view string buf, SpanOrOwned s, out view string from buf, s)
```

The body check accepts a return whose borrow roots at any listed parameter.
With that, `SpanOrOwned` is ordinary library code in the shape asked for: an
owned `string` arm plus a span arm, a free `read(buf, field)`, and the
field's own destructor freeing only the owned arm.

**Checking the buffer (open question):** catching a span read against the
wrong buffer at compile time per instance needs region-style typing (a
span's type names the binding it came from). A phantom type parameter (as
`ArenaRef<T>` does) separates buffer _types_ only, and costs every user a
tag type. A runtime buffer id in each span (one compare per read) is the
cheap option; `Arena` has the same gap (an `ArenaRef` from arena A used on
arena B), so one answer could cover both.

## Mutable-in-Immutable residuals (the syntax-gated remainder)

The contract half of Valen's Mutable-in-Immutable shipped piecemeal as the
declared-effects machinery: `{ entities }` on a ref param IS "may displace
`entities` and nothing else", body-verified; the aliasing relaxation
(disjoint declared sets) is the call-site distinctness; place-scoped List
slot writes are element-level mutation-without-displacement for modeled
calls. What remains is gated, recorded so the next request lands here:

- **Element-place declared effects** (`{ entities[i] }`-style): letting a
  signature promise in-place element writes without displacing the field,
  so wrapper methods over `set` pass place precision through to callers.
  The sound floor today is rule 2 as-is — any mutator call on a `self.X`
  receiver requires `X` in the set — because a wrapper declaring less would
  let callers' element borrows survive its internal slot displacement
  (unsound for mv-element lists). Needs signature surface (new syntax).
- **Scalar-element `set` exemption from rule 2**: a modeled `set` on a
  scalar-element list (`List<int>`) writes a slot that cannot dangle
  anything (the type-stability exception, type-derived from the
  signature's element type), so rule 2 could exempt it and shave annotation
  churn for scalar-state methods. Sound but type-dependent set semantics;
  do it with the first concrete churn complaint.

## Context measurement hazard: agent/background shells are not the interactive baseline

Recorded 2026-11-03 (full story: docs/scratch/ALLOCATOR_PLAN.md). The same
binaries measure consistently slower — ~25-40% on clock-bound code — when
run from agent-spawned shells vs an interactive terminal on this fanless M2
Air, varying with machine state, and the penalty falls specifically on
OS-memory-service-heavy allocation paths (page-allocator churn, libc
malloc/free churn); memory-reusing workloads and pure compute are
context-equal (verified with a spin probe: ~2.7s in both contexts). An A/B run
entirely inside an agent shell can therefore turn a neutral change into a
phantom "Large" win if one side sits on the clock-bound side of the line.
This produced a false −22%/−31% "Large" receipt for the allocator attempt
(reverted; the implementation is preserved on branch `allocator-eager`).
Rules of thumb:

- Measure performance from an interactive terminal, or verify an
  agent-context measurement with the same run from a terminal.
- Bracket A/Bs with a context-stable control row (Go binarytrees matched to
  the millisecond across contexts here; it served as the canary).
- A workload whose interactive-vs-agent ratio is ~1 is latency-bound; far
  from 1 is clock-bound. That ratio is itself a useful diagnostic (see
  ALLOCATOR_PLAN.md).
- The QoS mechanism was tested and REFUTED: a `pthread_get_qos_class_np`
  probe reports USER_INTERACTIVE (the highest class) for agent-shell
  processes — the gap is not a QoS/E-core placement effect. Exact
  attribution (P-core contention with the desktop session's load, or
  sustained-load frequency state on a fanless Air) needs `sudo powermetrics`.

## Use Fira Code in the bitmap share-card fallback

Recorded 2026-11-11. Share cards are rendered by Browser Run with Fira Code
(`site/src/lib/card_browser.ts`); both `pnpm dev` and `pnpm preview` carry the
remote `BROWSER` binding and use it. The pure-Worker fallback
(`site/src/lib/card.ts`: an ASCII 8x8 bitmap font) still looks rough. It is
only used when Browser Run is unavailable or fails (no binding/auth, quota, or
a screenshot error), but it could use Fira Code without a browser:

- **Precomputed alpha atlas (preferred)**: rasterize printable ASCII in Fira
  Code at the card's sizes at build time, embed the atlas (~20-40 kB gzipped),
  and blit it with coverage blending. Needs a build-time rasterizer
  (opentype.js plus a small scanline filler, or a committed atlas plus a
  regeneration script).
- **On-demand resvg-wasm**: include resvg's ~1.4 MB wasm as a static asset and
  render SVG text with the Fira Code TTF only when the fallback runs. The
  Worker script grows little, but the deployment carries a large asset.
- Either route remains ASCII-only unless a Latin-1/Unicode font subset is
  added; the browser path's ASCII subset has the same limitation for unusual
  identifiers.

Not done because Browser Run covers normal dev and production.

## Assignment-position lifting for `T ! E` bindings

Recorded 2026-11-13 from docs/ERRORS_PLAN.md's deferred item, when the plan
retired into docs/ERRORS.md — the plan's only open work. `var r = 0`
against a declared `int ! FileError` BINDING does not lift: only return
position lifts (the checker's bare-return lifting), and `expr!` propagates
from declaration initializers. Assignment lifting would apply the same
resolution order (as-is, then `T`, then `E`) to plain assignments against a
`!`-declared binding, so a result variable can be built up incrementally
without a match at every step. No in v1: no real consumer. Open design
questions when someone wants it: does the binding itself carry the set
(making every read of it checked-discarding), or does only the assignment
lift (the binding types `T`, checked-ness discharges at the lift)? And does
`r = expr!` compose with the in-flight-binding machinery the initializers
use?

## Share-card tokenizer: replace Shiki on the server

Recorded 2026-11-11. `/s/<code>/card.png` tokenises with `nomen-shiki` on the
server, but a card only needs the dark-plus token colours. If the Worker bundle
needs to shrink further, a small Nomen-specific tokenizer could replace it.

## Bundle macOS GUI builds into `.app`

Recorded 2026-11-12. A `nomen build` output is a bare executable
(`build/main`), so the Dock hover label is the binary's filename — "main".
The label is not a runtime property: `NSProcessInfo.setProcessName:` has no
effect, and the LaunchServices SPI `_LSSetApplicationInformationItem` +
`_kLSDisplayNameKey` (Avalonia/WebKit's workaround) reports success and
changes what `_LSCopyApplicationInformationItem` returns, yet the Dock still
shows the executable name for an unbundled process. `lsappinfo setinfo
--name` behaves the same way. macOS resolves the hover label from the bundle
at launch, not from live process state.

Emit a minimal bundle for macOS `run`/`build` instead:

- `build/<Name>.app/Contents/MacOS/<Name>` — the linked binary.
- `Contents/Info.plist` — `CFBundleExecutable`, `CFBundleIdentifier`,
  `CFBundleName`, `CFBundleDisplayName`, `CFBundlePackageType` (`APPL`),
  `CFBundleShortVersionString`, `CFBundleVersion`, `CFBundleIconFile`,
  `NSHighResolutionCapable`, `LSMinimumSystemVersion`.
- `Contents/Resources/<Name>.icns` — generated from
  `core/assets/nomen.png` (or a project icon); the runtime
  `setApplicationIconImage:` normalisation stays for custom `set_icon` art.

Name the bundle from `package.jsonc` (`name`), and keep the folder name and
both plist names identical — the Dock has historically preferred the folder
name over the plist keys. `nomen run` should exec the inner
`Contents/MacOS/<Name>` binary (not `open -W`) so stdout, exit codes and
Ctrl-C keep working. Tests stay on bare executables.

This gives the _app_ name, not the live window title. Renaming/re-execing a
bundle at startup to track the title is possible but not worth the complexity
and double-launch.

## Declaration/type generation (stage 6)

Two ideas surfaced by the stage-6 work, neither scheduled.

**Trait-conformer iteration.** `META.types_with("attr")` collects types
by attribute; the same mechanism could enumerate a trait's conformers
(`META.conformers("Sendable")`) for registry- or vtable-style
generation. It is the deepest of the iterable ideas because the
conformer set is open-ended — a conformance declared later in the file,
or in another module, must still participate — while every current
iterable is closed at the point it runs. Waiting on a concrete
consumer: runtime trait dispatch already covers the vtable case, so this
only earns its keep if generated code needs the list itself, not the
dispatch.

## Comptime residuals (from the retired plan documents)

TODOs carried over from the retired working notes `COMPTIME_PLAN.md` and
`COMPTIME_PLAN_2.md`, now folded into [`docs/COMPTIME.md`](./docs/COMPTIME.md)
and the comparison in [`docs/COMPTIME_COMPARISON.md`](./docs/COMPTIME_COMPARISON.md).

- **Type-level `#if` conditions** — conditions are limited to
  `META.arch`/`META.platform` because the fold runs before gather, so
  `#if META.info(T).field_count > 0` (or `META.is_struct(T)`) cannot
  resolve there. A second fold stage after gather (or a deferred
  type-condition pragma) would allow it.
- **Richer attributes** — arguments are single comptime literals and
  `.attr("x")` returns the first value only. D1 deferred per-field
  metadata (serde-style `default`, `skip`, `rename` grammars) until `#for`
  worked; it works now, so structured/named attribute arguments and a
  multi-value query surface are the next step for ORM/CLI-grade
  configuration.

## Early-exit coalesce: deferred shapes

`x ?? return` / `r !! return` (also `break`/`continue`) is a post-parse
lowering: a binding's whole
initializer, or an exit hoisted ahead of its statement (assignments,
arguments, operands). Not done:

- **Exits after an earlier call in the same statement.** `g(h(), f() ??
  return)` is refused: hoisting would run `f()` before `h()`. Lowering it
  would mean hoisting every earlier operand into its own temp, in order.
  Conditional positions (`a && (f() ?? return)`, `?.`) and loop headers
  are refused for the same reason.
- **`else return` on an `if`.** Not added: the `if` guard already narrows
  the code after it (`if v == null { return }`), so it would be a second
  spelling for the same thing.

## allmark's migration isn't pushed

allmark's Nomen port is on `main` of the local `~/Source/allmark` checkout (commit `bbbd054`), not on GitHub. Until it is, a
dependency on `https://github.com/andrewjk/allmark` (folder `nomen`) fetches the old code, which doesn't compile. Try it with the
new compiler first: 0.20 has stricter rules (`compiler/RULE_CHANGES.md`).

## A standard `Error` trait

Error enums already take methods and traits like any enum (SPEC, "Error
Enums"), but nothing says how an error describes itself, so generic code
can't report an arbitrary error. A standard `Error` trait — a `message()`
(or `describe()`) returning a human-readable string, perhaps defaulting to the
derived `to_string()` — would let:

- an uncaught failure from `main` (`pub func main = (out ! E)` prints an error's
  own `to_string`, else its case and data) or a `!!` abort print a message by one
  rule;
- `!!` include the message in its panic text;
- library code (logging, `Process` helpers, test assertions) accept `E: Error`
  and format any error.

Open questions: whether every `error` conforms automatically (with a derived
default) or opts in; the method name (`message` vs `describe`, and how it
relates to `Stringable.to_string`); whether it carries a cause chain
(`source()` in Rust's terms); and whether `HttpError`, `FileError` etc. in
`core/` should adopt it in the same change.

## Per-instruction profiles: xctrace works where `sample` and lldb don't

`sample` collapses offsets within a function, and an lldb interrupt loop is too
slow. `xcrun xctrace record --template 'Time Profiler' --time-limit 6s --launch -- <bin> <args>`
then `xctrace export --xpath '/trace-toc/run[@number="1"]/data/table[@schema="time-profile"]'`
gives one row per sample with frame addresses; subtracting the load slide (a
page multiple that puts a named frame inside its `nm` symbol) gives offsets to
line up with `otool -tv`. Samples pile on the instruction waiting to retire, so
a hot spot right after a load or at a loop's first instruction usually means a
slow dependency chain or a mispredicted exit, not that instruction.

## Packed structs and odd-width integers

Nomen's integers stop at the 8/16/32/64-bit sizes, and `bitset` only covers
flags, so tagged pointers, NaN boxing and other compact layouts mean hand-
written shifts and masks over a `uint64`. Zig's packed structs with
arbitrary-width integers (`u3`, `u61`) express these directly; the Rust
equivalent needs bitfield crates, and zackoverflow's "Zig vs Rust in 2026"
names this as a Zig advantage (an Objective-C tagged NSNumber pointer read
cleanly as a packed struct, but took raw shifts and masks in Rust).

A possible shape:

```
packed struct Tagged {
    var uint3 tag
    var uint61 payload
}
```

lowering to a single backing integer (here `uint64`) with field reads and
writes compiled to shift/mask sequences, and `as` casts to
and from the backing integer for interop. Open questions: whether odd-width
integers exist outside packed structs (arithmetic, overflow rules, literal
coercion), field ordering (LSB-first like Zig), the backing type's maximum
width, how `META.size_of`/`offset_of` report bit fields, and whether
`#for` reflection exposes bit offsets. Needs the compiler, the tree-sitter grammar and SPEC coverage.

## Loops as values: `break` with a value and a loop `else`

`break` carries no value and `for`/`while` have no `else`, so "find the first
match" needs a nullable variable plus a flag or an early `return` — the shape
where "forgot to set it" and off-by-one bugs live. Zig lets a loop yield a
value through `break` and gives it an `else` arm that runs when the loop ends
without breaking (matklad, "Zig's Lovely Syntax"). It fits Nomen's existing
`->`/`let` branch values:

```
const hit = for b of boxes {
    if b.contains(p) {
        break b
    }
} else -> null
```

Open questions: the loop's value type is the join of every `break` value and
the `else` arm (a `null` arm makes it nullable); whether a value loop without
an `else` is an error (like a `switch` expression without `case _`); whether
`while` gets the same form; how a moved (`mv`) break value is owned and
destroyed on the paths that don't take it. Needs the compiler, the tree-sitter grammar and SPEC coverage. Pairs with labeled breaks
(next section), which could carry a value too.

## Labeled `break` / `continue`

There's no way to leave or continue an outer loop from an inner one, so nested
loops need a flag or a helper function. Zig spells it `break :outer` on a
labeled loop. A possible Nomen shape (syntax not settled):

```
outer: for row of grid {
    for cell of row {
        if cell == target {
            break outer
        }
    }
}
```

Auto-free already cleans up intermediate scopes on `break`/`continue`; a
labeled jump must run the destroys of every scope it leaves, not just the
innermost loop's. Small on its own; if loop values (previous section) land,
`break outer value` should work too.

## Trait bounds: what is left

- A generic trait can't bound a function (`T: Iterable<int>`), and `type T`
  parameters and trait type parameters take no bounds.
- There is no bound for arithmetic. If generic maths comes up, add one `Numeric`
  for types whose `+`, `-` and `*` take and return the same type, not a trait
  per operator: `Duration * int` and `DateTime - DateTime` would need Rust's
  `Add<Rhs, Output = …>`.

## Cancellation-loop warning: misses

The warning (`loop_ignores_cancellation`, `compiler/src/warn_tasks.nm`) misses `for` loops over huge ranges, recursion, and blocking foreign/raw
calls (counted `while cond; update` loops are skipped on purpose). Short `while k < m`
loops stay flagged on purpose: each pass can take arbitrarily long.

## Cancel watchdog aborts the program, not the task

A cancelled task that never checks is caught by the cancel watchdog after
`NOMEN_CANCEL_GRACE_MS`, which stops the whole program. Stopping just the
stuck task isn't possible with cooperative cancellation; the open question is
whether a per-task kill (threads only) is worth having.

## Cancellation gaps on smaller paths

- A cancelled thread waiter polls and can take up to 20ms to notice.

## Terminal stack: remaining gaps

- `Console.resized()` polls TIOCGWINSZ; there is no SIGWINCH notification.
- Ptys are unsupported under Node.
- Canvas and TerminalView have iOS stubs only.
- Canvas keyboard input has no IME / dead-key composition (no
  NSTextInputClient): keys arrive as AppKit's `characters`.
- TerminalView has no reflow on resize, and finds URLs only in the text it
  shows (OSC 8 hyperlinks aren't kept, and a URL that wraps onto the next
  row is cut at the row's end). Mouse reporting covers presses, drags and the wheel; mode 1003's
  motion without a button isn't sent (Canvas has no hover events).

## Crypto residuals (after encryption and key derivation landed)

Recorded 2026-12-12, when `ChaCha20Poly1305`, `XChaCha20Poly1305`, `Scrypt`,
`Pbkdf2HmacSha256`, `SecureRandom` and `Console.read_password` went in.

- **Argon2id** (RFC 9106) isn't there; scrypt covers password key derivation.
  It needs BLAKE2b (64-bit words, as `Sha512` already has).
- **AES-256-GCM** isn't there either; ChaCha20-Poly1305 is the AEAD.
- **Linux untested at run time.** `SecureRandom` uses `getentropy` and
  `read_password` uses termios; both build for `--platform linux`, but only
  macOS has run them.

## Flaky: `TerminalView` "runs a program on a pty" under load

Failed once in a full run (the last line, `got:ok`, was missing, though the exit
status arrived) and passed three times alone. Not reproduced since, and not
fixed: about 19,000 runs of the pty transport (delays to 8 s,
up to 50 at once), 72 of the GUI program and 240 with the terminal resized as
the program exits lost nothing. Untested ideas: `run_pty` takes any failed
read as the end, so a spurious error would drop the rest; or the kernel
discards the output under extreme load (2026-12-24).

## Values that must be finished: containers other than `List`

A type with a `final func` and no `#destroy` can be a local, a parameter, a `List`
element (emptied with `for mv`), or a field of a struct whose own finishers move it
out. It can't yet be an element of an array or another container, nullable, or
captured by a closure: nothing would make the holder take each value out and finish
it. The checker rejects these. `for mv` itself only takes a `List`.

Related limit: `mv x.field` (a partial move)
only works in the block that declares `x`, not inside a nested `if` or loop.
Allowing it there needs runtime flags per field, so that `x`'s teardown knows
which fields are left.

## Linux: what has been run, and what hasn't

All the language's tests ran on Debian 13 arm64 (`compiler/dev/linux_tests.sh`, 2027-01-02). On x64 only six programs of `bench/` did,
linked with musl. Nothing runs either by itself. On arm64 the atomics need an ARMv8.1 CPU (not a Cortex-A53 or A72, as in a Raspberry
Pi 4).

## A global changed by another task: what the wait rule misses

A call that waits ends borrows of, and facts about, a global that another task can write
(2026-12-30). It doesn't cover:

- a `Thread` that changes the global while this one runs, with no wait between: a view or
  a length check on it can go stale at any moment (a data race, see the next section)
- a library destructor that waits (`ChildProcess`, `PtyChild`), at the end of a scope

It also rejects some correct code: a global that every task only touches under the same
lock, held across the wait, and one that a single task both changes and reads.

## Task races on a global: what the warning misses

Two tasks that write the same global at once get a warning (`task_race`). It says
nothing about (2026-12-28):

- one task, or the block's own code, reading or writing what another task writes
- tasks started in a nursery passed to another function, or detached in different functions
- two writes under two different locks, or after an `unlock()`
- a call through a function value, which could be any function

Making it an error needs flow analysis for `lock`/`unlock` pairs, or it would reject correct code.

## Stale values: a lambda that runs during the call

Passing a global to a function that changes the same global inside a lambda it calls isn't reported, as a lambda usually runs later.
Nor is a lambda or function value that takes a lock the caller holds (calls are followed by name only).

## Named time zones

`DateTime` has fixed offsets and the machine's local one. There is no `Europe/Paris`:
no way to read a moment in another place's time, or to add days to a local time and
have daylight saving followed. It would take a `TimeZone` type that reads the TZif
files in `/usr/share/zoneinfo` (and something else on Windows and JS, where `Intl`
knows them), and `TimeOs.local_offset` is the function it would stand in for.

## JS backend: time gaps

- `DateTime.now` is only as fine as `Date.now()`, a millisecond.
- Local offsets are whole minutes (`getTimezoneOffset`), so a local time from before
  standard time (New York in 1874 was -04:56:02) is up to a minute off what the native
  backends give.

## `from`: say which field a `ref out` method lends

`var t = book.first()` borrows the whole of `book`, so any call that may replace a field of
`book` ends the borrow, even `ref self { notes }` when `first` only ever returns something from
`titles`. A direct borrow (`book.titles.at(0)`) keeps its field; a method call loses it, because
only the body knows. The workarounds are `.copy()` and fetching it again.

The method could say it (discussed 2026-12-27, not started):

```
pub func first = (self, ref out string from self.titles) {
    return self.titles.at_or_panic(0)
}
```

- A borrow from the call ends only when something listed after `from` may be replaced.
- Every `return` has to come from a listed place, checked in the body.
- With no `from`, nothing changes: the result borrows the whole object.
- A trait method's implementation may list fewer places than the trait, never more.
- Not braces: `{ titles }` already means "may replace `titles`".

It only helps where the changing method declares its set (`ref self { notes }`). Passing the
object to a `ref` parameter ends every borrow either way. Start with fields of `self`. Later it
could name parameters (`from a`, `from self.items, fallback`), where a result is now tied to
every argument, and the view return in "Borrowed-or-owned string fields need multi-source view
returns" above is the same clause. The cost is that a public signature names a field, maybe a
private one, and that it is optional lifetime syntax, which Nomen otherwise doesn't have.

## Overriding System functions in tests, and to limit file access

A build could replace a System function without changing any signature: to send files to a
temp folder, make an open fail on demand, fix the clock, or refuse paths outside a folder
(discussed 2026-12-24, not started; the syntax is a placeholder):

```
override func File.open = (ref self {}, string path, string mode, out Result<bool, FileError>) {
    if !path.starts_with("/app/data/") {
        panic("file access denied: \{path}")
    }
    return original(path, mode)
}
```

- One function at a time, with `original` to call the one it replaces. Passed to the build, as in
  `nomen test --override mocks.nm`.
- The signature has to match exactly, field set and constraints included, and the build lists the
  overrides in use.
- Only the top-level project can supply them, or a dependency could replace `File` for everyone.
- An override covers the whole program, so a test that wants its own behaviour needs state the
  override reads ("fail the next open").

Start with tests only, with `File.open` and the clock as the first two cases. Randomness, the
environment and processes are the next targets.

**The main cost:** System is compiled ahead of time and its functions call each other, so
`File.read_all` would keep calling the original `open`. It needs a rebuilt, cached copy of System
for each set of overrides. File operations would also have to go through a few shared functions:
`File.delete` and `File.rename` never call `open`.

**Limiting file access** is a guardrail, not a sandbox. A program can declare its own
`foreign func` or start another process, and `..` or a symlink gets past a prefix check. A policy
build could refuse foreign functions outside System and block processes. It is close to
"Capability limits on dependencies" in [BLOOD.md](./docs/langs/BLOOD.md).

## Where `Regex` still differs from JavaScript

Found by running random patterns through both (none matters to the compiler):

- `replace_all` and `count` leave out an empty match at the very end of the
  input: `Regex.replace_all("$", "abc", "#")` is `abc`.
- A backreference to a group that took no part fails; in JavaScript it matches
  nothing and goes on.
- A repeated group keeps its last capture in rounds that don't set it;
  JavaScript clears it at the start of each round.
- The engine that `rx_compile` replaced (`match_here` and what it calls, about 1,500 lines of `Regex.nm`) only runs if `rx_compile`
  fails, which it never does. It lacks later fixes, and could go.

## Two `Uuid.v7` ids made in the same millisecond aren't in order

About one pair in seven isn't. They should count up within a millisecond, which RFC 9562 allows.

## The prover fuzzer doesn't write constraints on fields

`compiler/dev/fuzz/` guards lists and numbers only. Constraints on a struct's fields, and on fields that may be null, `#init` helpers
and arrays of a fixed length are only covered by programs written by hand (`compiler/test/unsafe/`).

## Quick fixes that 0.19 had

`nomen check --fix` and the editor no longer offer to declare a change that an error names (``Declare `out: self.count += 1` ``,
for `changes_length_undeclared`), to declare `out T` or `ref out T`, or to remove a field set that isn't needed.

## A bound is forgotten after six `if`s in a turn

With `while i < a.length && i < b.length && i < to.length`, and seven `if a.at(i) … b.at(i) { to.set(i, …) }` in a row, the last
`to.set` is refused: "Not known: i < to.length". The facts about `a` and `b` are still listed. Six are fine.

## `test_reading_discarding_succeeding_or_cancelling_never_reports` fails now and then

About once in 75 runs it prints `7` without `done`. `var _ = Thread(save(0)).start()` has an error that nobody reads, and the thread
may stop the program before the rest of it has run.

## What a few programs still lose against 0.19

With `--release` (aarch64), run one after the other on the same day:

- mandelbrot takes 1.10 times as long. 0.19 wrote out all five turns of the loop inside each block of `mbrot8`, so what the lanes
  have stayed in registers from one block to the next. Here that loop stays a loop, and its 16 registers are loaded before it and
  stored after it for each block. `lift.nm` would have to keep them over the loop around it, or write out short loops with a loop in
  them.
- json-serde-typed takes 1.07 times as long and merkletrees 1.05. Nothing in their profiles stands out. In merkletrees part of it is
  that `node.left = …` looks whether there is something to free, though the field was just made as `null`.

## `--release --arch c`: what working on the code before C costs

The compiler puts small functions in and lifts what it can out of loops before it writes C. That makes levenshtein 3 times as
fast, and particles 4.5. But clang then gets more code: edigits takes 650 ms to build, not 305, and pidigits about 600, not 290. And
loops runs for 638 ms, not 598, as what its inner loop adds up is kept in a variable. Without `lift_loops` it is as fast as before.
