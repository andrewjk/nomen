# PERF_PLAN_2.md — Ideas from the .NET performance series

Written Dec 2026. A pass over Stephen Toub's "Performance Improvements in .NET"
posts (.NET Core 2.0 through .NET 11), filtered for what carries over to an AOT
compiler with no GC. Most of each post is compiler reasoning and library
algorithms, not GC work, and much of it applies to Nomen.

Each item names the .NET receipt it rests on. Those are .NET microbenchmarks,
mostly x64: read them as direction and scale, not as a prediction for Nomen.
Nothing here is measured on Nomen yet. PERF_PLAN.md stays the record for the
earlier items; its "Already rejected" list still applies.

Sources (the .NET 7 post uses an underscore slug; the hyphenated one 404s):

- https://devblogs.microsoft.com/dotnet/performance-improvements-in-net-core
- https://devblogs.microsoft.com/dotnet/performance-improvements-in-net-core-2-1
- https://devblogs.microsoft.com/dotnet/performance-improvements-in-net-core-3-0
- https://devblogs.microsoft.com/dotnet/performance-improvements-in-net-5
- https://devblogs.microsoft.com/dotnet/performance-improvements-in-net-6
- https://devblogs.microsoft.com/dotnet/performance_improvements_in_net_7/
- https://devblogs.microsoft.com/dotnet/performance-improvements-in-net-8
- https://devblogs.microsoft.com/dotnet/performance-improvements-in-net-9
- https://devblogs.microsoft.com/dotnet/performance-improvements-in-net-10
- https://devblogs.microsoft.com/dotnet/performance-improvements-in-net-11

| #   | Item                                                                                    | Area     | Effort | .NET receipt                                      |
| --- | --------------------------------------------------------------------------------------- | -------- | ------ | ------------------------------------------------- |
| 1   | ~~Shortest float-to-string in one pass~~ **LANDED Dec 2026: −96% / −94% (C / aarch64)** | library  | M      | double ToString 2018 → 258 ns (Linux, Core 2.1)   |
| 2   | ~~Substring search via first-byte scan~~ **LANDED Dec 2026: −87% / −42% (aarch64 / C)** | library  | S–M    | 1,063 → 56 µs on a book text (.NET 7)             |
| 3   | ~~Int-to-string two digits per divide~~ **LANDED Dec 2026: −10% to −30%**               | library  | S      | 10-digit int 27 → 17 ns (.NET 8)                  |
| 4   | Single-probe get-or-insert on Map (**LANDED Dec 2026**)                                 | library  | S      | counting loop 95 → 50 µs (.NET 6)                 |
| 5   | ~~More bounds-check discharge facts~~ **LANDED Dec 2026: 6 new index shapes**           | compiler | S–M    | code-size wins, 15–45% smaller methods            |
| 6   | Branch rewrites and aarch64 peepholes (**PARTLY LANDED Dec 2026: −15% to −88%**)        | compiler | S each | code-size wins, 1–2 instructions per site         |
| 7   | ~~Stack allocation of non-escaping temps~~ **PARTLY LANDED Dec 2026: 7× to 11×**        | compiler | L      | array passed to helper 11.6 → 4.0 ns, 48 B → 0    |
| 8   | ~~Regex literal search, atomicity, bumping~~ **LANDED Dec 2026: 9× to 470×**            | library  | M      | `.*stephen` 104 ms → 0.34 ms (bump-along, .NET 7) |
| 9   | ~~Channel and coroutine fast paths~~ **LANDED Dec 2026: handoffs 2× to 4×**             | runtime  | M      | completed-chain 21 ns/144 B → 6 ns/0 B (.NET 11)  |

## 1. Shortest float-to-string in one pass — LANDED (Dec 2026)

`float.shortest_scientific` found the shortest form that reads back exactly by
trial: `snprintf("%.*e", p)` then `strtod`, for p = 0 up to 16 — up to 17
format/parse pairs per number — and `format_scientific` then re-parsed the `%e`
text through several temporary strings.

Landed: a pure-Nomen port of Schubfach (the JDK's DoubleToDecimal) in
core/System/float.nm, one source for both native backends (`mul_hi` is the
only raw piece). `append_shortest` writes straight into a StringBuilder, so
`to_string` is one buffer and `StringBuilder.append(float)` no longer makes a
temporary string. Two deviations from the JDK code: for the lowest exponent
(subnormals) the one-digit-shorter step is widened to a loop, since the JDK
keeps two digits (`4.9E-324`) where the shortest is `5e-324`; and the result is
formatted in Nomen's layout, not Java's. The JS backend now takes
`toExponential()`'s shortest digits instead of the same trial loop.

Validation: identical to JavaScript's shortest round-trip digits on 200,000
splitmix64 bit patterns plus ~4,400 edge cases (every power of two, small
subnormals, decimals of 1–9 digits), on both backends.
test/float_to_string.test.ts pins the edges.

Output change: an exact power of two whose interval is lopsided could print 17
digits where 16 read back (`7.1202363472230444e-307` is now
`7.120236347223045e-307`); 46 of the 4,400 edge values, none of the random
ones.

Receipt (600k conversions: short decimals, long quotients, 1e-9-scale values;
best-of-3 user time, interleaved): C 1.63 s → 0.07 s (−96%), aarch64 1.94 s →
0.12 s (−94%).

## 2. Substring search via first-byte scan — LANDED (Dec 2026)

`String.index_of_from` called `match_at` at every position, which compares a
byte at a time through `at()`.

Landed: `find_bytes` (core/System/String.nm) jumps to candidates with libc
`memchr` on the needle's first byte and checks the rest with one `memcmp`.
`index_of_from` (so `index_of`, `contains`, `split`), `replace_all` and
`replace_first` use it; `replace_first` also lost its per-byte copy loop.
`last_index_of_from`, `starts_with` and `ends_with` still use `match_at`.

Validation: 20,000 random a/b/c texts and needles (dense, overlapping
matches) give the same `index_of_from`, `contains`, `replace_all`,
`replace_first` and `split` results as JavaScript, on both backends.
test/string_search.test.ts pins the edges.

Receipt (a 64 KB text, 2,000 × four searches; best-of-3 user time,
interleaved): aarch64 2.26 s → 0.30 s (−87%), C 0.45 s → 0.26 s (−42%; clang
already optimized the old byte loop). The shape is near worst case for a
first-byte scan: three of the four needles start with a byte that recurs every
16 bytes, so `memchr` returns often.

Remaining: .NET 7's next step — scan for the first and last needle bytes at
their fixed distance (NEON), which skips most false candidates (pick the
rarer byte; a rare first byte alone regressed 1.11×). `last_index_of` could
use the same primitive backwards (glibc has `memrchr`; macOS does not).

## 3. Int-to-string two digits per divide — LANDED (Dec 2026)

`int.to_string` emitted one digit per `% 10` / `/ 10`. Every decimal int
renderer now produces two digits per step: the C bodies (`int.to_string`,
`StringBuilder.append_int`, the C interpolation helper) use a 200-byte
digit-pair table; the aarch64 bodies (`int.to_string`, the aarch64
interpolation helper) divide by 100 with a multiply (`umulh(v >> 2,
0x28F5C28F5C28F5C3) >> 2`) and split the pair with `(r * 103) >> 10`.
aarch64 `int.to_string` also copies with `memcpy` instead of a byte loop. The
aarch64 interpolation helper used `udiv` per digit before.

Receipt (10M random ints over 1–19 digits, user time, best of 3):

| shape           | C           | aarch64     |
| --------------- | ----------- | ----------- |
| `v.to_string()` | 0.33 → 0.23 | 1.04 → 0.94 |
| `sb.append(v)`  | 0.50 → 0.41 | 0.48 → 0.48 |
| `"\{v}"`        | 0.96 → 0.90 | 1.40 → 1.04 |

Validated against BigInt formatting on 20,000 values (every digit-count
boundary, both extremes, negatives) through all three shapes on both
backends. aarch64 `append_int` already built digits in registers and was left
alone.

Remaining: the rest of the time is the per-string `malloc` (aarch64
`to_string` is still ~4x C's, which inlines and fuses better). The table-based
digit count was not needed: rendering backward into a stack scratch already
sizes the output. .NET's small-int string cache does not fit: `to_string`
returns an owned string the caller frees, so a shared one would need a
non-owning flag.

## 4. Single-probe get-or-insert on Map — LANDED (Dec 2026)

`Map` offered `set`, `add`, `get`, `get_or`, `get_or_panic`, `has`, `remove`
and `copy`, so getting a value or inserting a default took two or three
probes (`if !m.has(k) { m.set(k, …) }` then `ref v = m.get_or_panic(k)`).

`get_or_insert(mv TK key, func (out TV) make, ref out TV)` does it in one
probe and calls `make` only on a miss:

```
ref g = groups.get_or_insert(k, () => List<int>())
g.push(x)
```

- `ref v = m.get_or_insert(k, make)` lowers to the internal `insert_ptr` slot
  borrow, as `get_or_panic` lowers to `get_ptr`; `insert_ptr` is on the
  `KeyBorrowable` trait, so the rewrite is keyed on the trait.
- Both methods probe first (the hit path) and only then run the allocation
  and load-factor checks in `insert_slot`. Without that fast path, grouping
  was 3–9% slower than the old idiom.
- On a hit an owning key is freed through an empty `drop_key(mv TK key)`
  (FOLLOWUP.md: a `const x = mv v` inside a constant-folded `if` loses its
  destroy on aarch64).
- JS: `__map_get_or_insert(map, key, make)`.

Landing it took four compiler fixes: func-param calls in generic methods
specialized before their body was checked (C and aarch64), and on aarch64
struct results of func values, lambdas inside loops, and lambda arguments
marking the enclosing call's result as owned.

Receipt (30M ops over 4,096 int keys, best of 3):

| shape                                                        | C     | aarch64 |
| ------------------------------------------------------------ | ----- | ------- |
| `has` + `set` + `ref get_or_panic`, `set(k, get_or(k, 0)+n)` | 0.262 | 0.474   |
| grouping: `ref g = m.get_or_insert(k, () => List<int>())`    | 0.219 | 0.426   |
| counting: `ref n = m.get_or_insert(k, () => 0)`              | 0.211 | 0.386   |
| counting: `m.add(k, n)`                                      | 0.192 | 0.338   |

`add` stays the fastest way to count. An eager `get_or_insert(k, fallback)`
was tried first and dropped: building and freeing the fallback on every hit
made grouping 13% (C) and 19% (aarch64) slower than the old idiom.

## 5. More bounds-check discharge facts — LANDED (Dec 2026)

Nomen has no runtime bounds checks to drop: an index the checker can't prove
is a compile error, so each new fact removes a guard or an `at_or` the user
had to write. A probe of 30 shapes found these already proved: `xs.length -
1` after a length guard, `i ± 1` under guards, ranges from 1, the last
element after `push`, and a length snapshot (`const n = xs.length`).

Added (check/utils/compound_index_bounds.ts, summarizing a compound argument
from facts about its operands, plus two prover rules):

- `x % n` is `< n` when `n > 0`, and `>= 0` when also `x >= 0`.
- `x & m` (literal `m >= 0`) is in `[0, m]`; a literal bound `x < 8` now
  chains through a guard `xs.length >= 8`.
- `e / c` is `>= 0` when `e` is, and `< e` when `e > 0` and `c >= 2`.
- `lo + (hi - lo) / c` lies in `[lo, hi]` when `lo <= hi`.
- `n - c - i` is `< n` when `i >= 0`, and `>= 0` when `i <= n - c`.
- `a == b` (neither side a literal) records both `a <= b` and `a >= b`, so a
  bound carries across equal lengths.

Each has a negative test that drops one needed fact (test/
compound_index_bounds.test.ts). SPEC.md lists them under the provable fact
set.

Not done:

- The full binary-search loop (`lo = mid + 1` reassigns `lo`, which drops
  `lo >= 0`); it needs facts that survive an assignment from a proved value.
- `.NET`'s other items don't apply: shared checks for several constant
  indexes and overflow-check removal are runtime costs Nomen doesn't pay,
  and a store proving `len > k` is already the `set` contract.

## 6. Branch rewrites and aarch64 peepholes — PARTLY LANDED (Dec 2026)

Landed (release builds; aarch64, 100,000 elements × 2,000 passes, best of
5):

| Kernel                                    | Before  | After   | Change                 |
| ----------------------------------------- | ------- | ------- | ---------------------- |
| `t += a[i] * b[i]`                        | 0.098 s | 0.073 s | `madd`                 |
| `t += (a[i] >> 8) & 255`                  | 0.116 s | 0.099 s | `ubfx`                 |
| `if v >= 100 && v <= 600 { n += 1 }`      | 0.637 s | 0.079 s | `cinc`, no mispredicts |
| `h = h * 33 + c`                          | 0.249 s | 0.205 s | `add x, x, x, lsl #5`  |
| `if c == ' ' \|\| … { n += 1 }` (4 cases) | 0.305 s | 0.295 s | loop rotation only     |

- Range `for` loops emitted their exit test as `bge`, which the loop
  rotation pass (`asm_loop_rotate.ts`) didn't recognize, so every range loop
  kept a test at the top and a jump at the bottom. They now emit `b.ge` and
  rotate.
- asm_branch_cinc.ts: a conditional branch (or `cbz`/`tbz`) around one
  `add xN, xN, #1` becomes `cinc`. A counting `if` over random data
  mispredicted about half the time.
- asm_arith_fuse.ts: a right shift then a low mask → `ubfx`; `mul` then a
  one-use `add`/`sub` → `madd`/`msub`; a multiply by `2^k`, `2^k + 1` or
  `2^k - 1` → a shift, an add of the shifted value, or a shift and a
  subtract.
- asm_fold64.ts: a shift by a constant register takes the immediate even
  when the register is read again (the mov stays).

Already in place before this: `x - lo <= hi - lo` for range checks,
`and`+`cbz` → `tbz`, and `cset`/`cinc` from compare-and-add.

Not done:

- `&&`/`||` chains → `ccmp` (the asm validator has no `ccmp` yet), and
  membership in a small constant set → a bit test against a mask. The
  whitespace kernel above is the case both would help.
- `match` over constant strings, default-then-overwrite selects, adjacent
  stores → `stp`.

The original list:

- `x == 0 || x == 1 || x == 2` → one unsigned compare; `lo <= x <= hi` →
  `(uint)(x - lo) <= hi - lo`.
- Membership in a small constant set → one bit test against a mask.
- `match` over constant strings → switch on length, then first byte, then one
  compare at the leaf.
- aarch64: `and`+`cmp #0` → `ands`; shift+mask → `ubfx`; `mul`+`add` → `madd`
  (and `msub`, `mneg`); `&&` chains → `ccmp`; adjacent stores → `stp` / one
  wider store; conditional increment → `csinc`. Check each against the existing
  passes (`asm_cset_cinc`, `asm_pair_saves`, `asm_logical_imm`) first.
- Default-then-overwrite (`var x = false; if c { x = true }`) canonicalized to
  the same select as an explicit else, and if-conversion inside loops.

## 7. Stack allocation of non-escaping temporaries — PARTLY LANDED (Dec 2026)

A local array literal is already a stack array, and so is a literal passed
to a raw `T[]` parameter. The heap traffic was at the `Array<T>` boundary:
an array literal passed to an `Array<T>` parameter, or a stack array copied
into one, became a `malloc`'d `_param_N` buffer freed when the caller's
scope ended. When the parameter borrows the array (not `mv`, not `ref`), the
argument can't outlive the call, so that buffer now lives in the caller's
frame (DeclarationNode.stack_buffer, set by check_function_call's
stack_array_arg): flat arrays of scalars or strings, up to 1 KiB of
elements. String elements are still freed one by one.

| `sum(Array<int>)` called 20M times | Before  | After       |
| ---------------------------------- | ------- | ----------- |
| `sum([i, i + 1, i + 2])`, aarch64  | 20 ns   | 3 ns        |
| `sum(local)` (stack copy), aarch64 | 21.5 ns | 5.5 ns      |
| both, C (clang -O3)                | 18.5 ns | folded away |

test/stack_array_args.test.ts covers the literal, copy, string-element,
in-loop, `mv` and over-size cases on both backends under the audit.

Inline capturing lambdas: a capturing lambda written as a call argument
(`pick(() => i * 2)`, `m.get_or_insert(k, () => k * 3)`) was a malloc'd env
and a malloc'd 32-byte descriptor, both freed once the call returned. The
call site already disposed of them, so nothing could hold them past the
call; both now live in the caller's frame (`owned = 0`), and the call site
runs the env destructor for string and struct captures (CLOSURE.md,
"Current restrictions"). On C, clang then inlines the whole call.

| 10M calls / 3M map ops (wall, per op)        | C before | C after     | aarch64 before | aarch64 after |
| -------------------------------------------- | -------- | ----------- | -------------- | ------------- |
| `pick(() => i * 2)`                          | 37 ns    | folded away | 41 ns          | 3.7 ns        |
| `m.get_or_insert(k, () => k * 3)`, then `+=` | 39 ns    | 2 ns        | 43 ns          | 5.7 ns        |

test/frame_closures.test.ts covers plain, method and `get_or_insert` calls
with scalar, string and struct captures under the audit.

Not done:

- The other `_param_N` hoists: an operator operand (`a + [1, 2]`), a
  receiver or row argument, and nested arrays.
- A capturing lambda bound to a local and only ever passed as a borrow
  (`const f = () => ...; pick(f)`) is still a heap closure: it needs an
  escape check on the local.
- Larger arrays, or a length known only at run time (alloca with a cap).

The original notes:

.NET 9–11's main allocation work: prove a heap allocation does not escape the
frame and put it on the stack, dropping the free. Ownership makes the escape
proof easier than in a GC language. PERF_PLAN item 1 found the tree benches are
not allocation-bound, so the win is in short-lived temporaries (array literals
passed to helpers, closures, iterator state), not those benches.

## 8. Regex: literal search, atomicity, bump-along — LANDED (Dec 2026)

Two skips in the compiled engine's search loops (core/System/Text/Regex.nm,
`rx_candidate` and `rx_after_fail`), used by test, match, find, captures,
count and replace_all:

- Required literal: in a one-alternative pattern, the longest run of plain
  literal steps among the leading single-byte steps. The search finds it with
  `index_of_from` (memchr/memcmp), then backs off to the earliest start that
  could reach it: the most bytes the leading steps consume when that's
  bounded, else as far back as the bytes before it all belong to the set
  those steps consume.
- Leading `.*` (or `.+`, `.{n,}`): a failed attempt has already tried the
  rest of the pattern at every split up to the newline, so the next attempt
  is the next line.

Counts over 5 MB of English-like text, aarch64 release, CPU seconds (the
bigger ones measured on 50 MB and divided by 10):

| Pattern                 | Before | After |
| ----------------------- | ------ | ----- |
| `.*stephen`             | 3.81   | 0.008 |
| `[a-zA-Z]+ing`          | 0.526  | 0.014 |
| `[a-z]+ing `            | 0.534  | 0.014 |
| `\s[a-zA-Z]{0,12}ing\s` | 0.296  | 0.032 |
| `[a-q][^u-z]{13}x`      | 0.674  | 0.003 |

Unchanged: literal and alternation patterns (`Sherlock|Holmes|Watson`, all
of regex-redux's counts) already take the shift-and path, and patterns that
start with a group (`(the|of|and) [a-z]+ house`) or have several top-level
alternatives get neither skip. regex-redux spends most of its time in the
shift-and loop (about 2.4 ns a byte), so it doesn't move.

test/regex_literal_skip.test.ts checks each skip against RegExp's answers on
all three backends.

Not done:

- Auto-atomic loops; alternation dispatch on the first byte and shared-prefix
  factoring; a literal inside a leading group or across alternatives.

The original notes:

The compiled engine already has a first-character bitmap prefilter. Next steps:

- Search for the pattern's rarest required literal (`memchr`/`memmem`) and back
  off to the match start.
- Auto-atomic loops: emit a loop without backtracking state when what follows
  cannot overlap it (.NET 10: `[a-zA-Z]+\b` 117 → 22 ns).
- Never move the bump-along start backwards (.NET 7: `.*stephen` 104 ms →
  0.34 ms).
- Dispatch alternations on their first literal byte; factor shared prefixes.

regex-redux in bench/ measures this directly.

## 9. Channel and coroutine fast paths — LANDED (Dec 2026)

PERF_PLAN item 16 (async paths audit) had never been measured. Two of the
.NET checklist items were already true here: a waiter is the fiber itself
(`wait_next` is an intrusive link), so parking and waking allocate nothing,
and a cancelled waiter unlinks itself on resume. What cost time was
elsewhere:

- A plain thread (`main`, a `Thread` task) waiting on a coroutine paid two
  cross-thread kernel wakes per handoff: the coroutine went to a sleeping
  pool worker, and its reply woke the thread's condition variable. Now a
  plain thread about to block on a channel, a task result or a nursery join
  first runs a queued coroutine itself (`__nomen_fiber_help`), which is
  usually the one it waits on. This covers the "awaited call that completes
  synchronously" item: `Coroutine(f(x)).start().result()` runs `f` inline.
- The C runtime switched fibers with `swapcontext`, which on macOS swaps
  the signal mask (a syscall) on every switch. On arm64 with clang it now
  uses the same register switch as the aarch64 backend; other hosts keep
  ucontext.
- `ChannelSet.wait` took the set's lock and every channel's lock again to
  unlink, even when the first channel it checked was ready and it had linked
  into nothing. That case now takes one channel lock.
- Every message was a malloc'd queue node, freed on receive (macOS's free
  reads the clock). A channel keeps its last received node as a spare,
  swapped atomically, so a send and receive in step allocate nothing.

Found and fixed on the way (aarch64): a `float` argument to `Thread(...)` or
`Coroutine(...)` crashed, a `float` result came back as garbage, and the
fiber switch didn't save d8–d15, so two coroutines keeping floats across a
channel wait corrupted each other's.

Wall time per operation, release builds, M-series Mac:

| Bench (per operation)                       | C before | C after | aarch64 before | aarch64 after |
| ------------------------------------------- | -------- | ------- | -------------- | ------------- |
| send then receive, one thread               | 30 ns    | 23.5 ns | 33 ns          | 27.5 ns       |
| coroutine producer → main, capacity 64      | 118 ns   | 49 ns   | 129 ns         | 57 ns         |
| ping-pong round trip, main ↔ coroutine      | 6.7 µs   | 1.6 µs  | 5.6 µs         | 1.75 µs       |
| `Coroutine(f(x)).start()` then `.result()`  | 9.3 µs   | 2.85 µs | 5.2 µs         | 3.1 µs        |
| select over two ready channels (one thread) | +18 ns   | +6.5 ns | +20 ns         | +9 ns         |
| select over two coroutine producers         | 230 ns   | 172 ns  | 235 ns         | 207 ns        |

Not done:

- A dedicated two-channel select: once the extra locks were gone, select's
  own cost was a few nanoseconds; the concurrent case is lock contention
  between the producers and the selecting thread.
- A channel holding several messages still allocates a node per message
  (one spare only).
- A coroutine an idle worker grabs before the waiting thread can run it
  still costs the cross-thread wake, and every schedule from a plain thread
  signals an idle worker.
- The C runtime on hosts other than arm64 (or without clang) keeps
  `swapcontext`.

## Not pursued

- GC tuning, JIT tiering/OSR, write barriers — no counterpart.
- Profile-guided devirtualization and layout — needs a profiling build; large.
- Allocator pooling — PERF_PLAN item 1, measured neutral.
- Basic trait devirtualization — PERF_PLAN item 11, landed.
