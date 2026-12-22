# Loop facts: checking a loop body for every iteration

Status: all four parts landed 2026-12-22. "The bug" and "What breaks" describe
the compiler before them. Tests: test/loop_facts.test.ts.

## The bug

`check_while_loop_node` and `check_for_loop_node` check a loop body once,
in a cloned status that starts from the facts that hold before the loop. A
`var` the body assigns therefore still carries its pre-loop value inside the
body, and an index proof can rest on a value that only holds on the first
pass. Each of these compiles today, and each writes past the end of a
4-element array:

```
var chars = Array<int>.with(0, 4)
var count = 0
var m = 10
while m > 0 {
    chars.set(count, 1)   // "proved" from count == 0
    count += 1
    m -= 1
}
```

```
var a = Array<int>.with(0, 4)
var k = 0
for j of 0..10 {
    a.set(k, j)           // "proved" from k == 0
    k += 1
}
```

```
var a = Array<int>.with(0, 4)
var i = 0
var n = 0
while n < 10 {
    a.set(i, 1)           // "proved" from i == 0
    i = n * 7
    n += 1
}
```

The same access outside a loop (`var i = 9; a.set(i, 1)`) is rejected, so
the hole is the loop, not the prover. The backends emit unchecked loads and
stores for proved indices, so this is a memory-safety hole, not just a
missed diagnostic.

After the loop, the facts are already handled: `forget_loop_assigned_bounds`
(src/check/utils/flow_bounds.ts) clears what the body could have changed,
keeping the bound a one-way mover preserves (`count += 1` keeps
`count >= 0`), and `forget_loop_changed_paths` does the same for field
paths (`xs.length` after a `push`).

## What breaks if the body is widened today

The obvious fix is to call the same forgetting on the body's status before
the condition is checked. I tried it behind a flag (2026-12-22) to measure.

**System library: 7 errors, all in `core/System/Format.nm`**, in
`int_base`, `uint_base` and `pat_digits10`. Each is the first example
above: `while mag > 0 { chars.set(count, …); count += 1 }` into a fixed
72- or 20-slot scratch array. They are safe only because a 64-bit number
has at most 64 digits, which the prover can't see. Adding the bound to
the condition (`while mag > 0 && count < chars.length`) clears all
seven. (The FOLLOWUP note recorded 12 errors including BigInt; BigInt no
longer depends on it.)

**Tests: 10 of 944** in the 13 most loop- and bounds-heavy test files
(test/spec, test/readme, the bench corpus, flow_bounds, the contract
tests, for/while loop tests). None of the 532 SPEC and README examples
broke, and 1 of the 43 bench programs did (fannkuch-redux). The 10 fall
into four groups:

| Group                                           | Cases                                                                                                                                                                                                              | What it means                                                                                                         |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------- |
| A. Real holes                                   | fannkuch's `while true { count.set(k, …); k += 1 }`, `while is_a(src.slice(i, src.length)) { i += 1 }`                                                                                                             | The proof really did rest on the first iteration. These should be errors.                                             |
| B. A prover bug the widening exposes            | two flow_bounds error tests whose message turns into "not satisfied"                                                                                                                                               | See "The interval comparison says false too eagerly" below.                                                           |
| C. Prover gaps the first-iteration constant hid | `slice(q, q + 1)` under `q < src.length`; `j < buf.cap - d` with `d == 3` not giving `j < buf.cap` (the other two flow_bounds tests); fannkuch's `while lo < hi` swap, which needs `lo < hi <= p0 - 1 < pp.length` | True facts the prover can't combine. With a literal they used to pass through the constant.                           |
| D. Facts that hold on every iteration           | the two-row edit distance, which swaps `prev` and `curr` (`prev = mv curr; curr = mv t`) each pass                                                                                                                 | Both arrays have length `len` at every loop entry, but widening forgets it because they're assigned. Needs induction. |

Group C is not caused by loops. `slice(q, q + 1)` under `q < src.length`
is rejected today, without widening, in a plain `for q of 0..src.length`
loop over a parameter string. A literal string only passed because `q`
was the constant 0.

### The interval comparison says false too eagerly

`evaluate_numeric_comparison` in src/check/utils/evaluate_const_condition.ts
decides `v + c < r` like this:

```ts
if (max_v < r) return true;
if (max_v >= r) return max_v === r ? "unsafe" : false;
```

`max_v >= r` only means some value in the range might fail. `false`
should need every value to fail (`min_v >= r`). Today this mostly shows
as the wrong message ("not satisfied" where "cannot be verified" is
meant), because both are errors. But `false` also stops the prover before
the symbolic facts are consulted. So once a widened counter has an open
upper end (`forget_loop_assigned_bounds` writes it as `Infinity`), every
`j < E` read fails, even when `j < buf.cap - d` is known. The same
happens after loops today, wherever a post-loop guard relies on a
symbolic bound.

## Design

Four parts, in landing order. The first two change nothing that compiles
today except the Format guards; the third is the breaking change; the
fourth wins back the sound proofs the third loses.

### 1. Prover fixes (no loop changes)

Landed 2026-12-22. What it took differed from the first plan in three places,
noted here:

- **An infinite end decides nothing.** `evaluate_numeric_comparison` now
  treats an `Infinity`/`-Infinity` end as absent. The broader change first
  planned ("false only when every value fails") was wrong: a `for` loop
  variable takes every value in its range, so `for i of 0..10 { a.set(i, …) }`
  on 4 elements really is "not satisfied". Also, a symbolic fact already
  beats a numeric false (`evaluate_operation` defers it), so the bug only
  affected the message, not what compiles.
- **`x < L` proves `s.slice(x, x + 1)`.** This needed two pieces:
  - A strict bound proves an inclusive target one lower
    (`strict_implies_inclusive`: `end < s.length + 1` gives
    `end <= s.length`).
  - An offset argument keeps its link to its base. A call argument `q + 1`
    now aliases `"q + 1"`, so `end >= start` against a sibling `start = q`
    proves by alias arithmetic. Before, only a path base (`xs.length - 1`)
    got an alias.
- **`x < E - d` gives `x < E` when `d >= 0`**
  (`without_nonnegative_term`). The sign comes from a constant, a range or a
  numeric lower bound on `d`. `x < E + d` gives nothing. Reassigning `d`
  sweeps the fact, as before.
- **Chaining.** Strict chains (`x < v < E`) and the lower chain
  (`hi > lo >= 1` gives `hi >= 0`) already worked. The missing link was an
  inclusive one: `x <= v` and `v < E` now give `x < E`.

The tests are in test/flow_bounds.test.ts, "bounds from related facts",
and use parameters, so no starting value can stand in for a proof.

### 2. Library guards

Landed 2026-12-22. Tighten the three Format loops to `while mag > 0 && count < chars.length`
(`while m > 0 && count < chars.length` in `pat_digits10`). No behaviour
change: the guard never fails for a 64-bit value.

### 3. Widen at loop entry

`widen_loop_entry` (src/check/utils/loop_facts.ts) runs on the body's status
before the condition and body are checked, and forgets every fact the loop
could change. The condition is then narrowed into the widened status, so
`while j < n` still gives `j < n` inside the body, and `count += 1` from 0
keeps `count >= 0`. Facts on anything the loop doesn't touch flow in
unchanged.

The first plan was to reuse the two post-loop functions as they were. That
couldn't work: `forget_loop_changed_paths` reads marks that checking the body
leaves on its calls, so before the body there is nothing to read. The widening
reads the unchecked body instead and covers more than counters:

- assigned variables, including ones passed by `ref`;
- field paths that are assigned, passed by `ref`, or changed by a method: a
  receiver's method is looked up by name, one that only grows a length keeps
  its lower bounds, and one that can't be found changes everything;
- the length a string or heap array was made with, which sits on its type;
- what a name stands for (`const n = xs.length`), non-zero and disjointness
  facts.

Null state works the other way round, because dropping a null error would leave
the read half-checked: the body is checked as if nothing changed, and if a pass
can end with a variable null, `check_null_entry` checks a copy that starts with
it null and reports what that finds. A body that can't be copied (see part 4)
starts with every nullable it assigns possibly null.

A rejected access that the pre-loop facts would have proved says so: "'i'
changes in this loop, so what was known before the loop may not hold here".

### 4. Keep facts that hold on every pass (induction)

Widening forgets too much for group D. `settle_trial`
(src/check/utils/loop_induction.ts) recovers those facts, and only runs when
the body's own check left an unproven access:

1. **Candidates:** the pre-loop facts the widened status no longer proves, each
   as a comparison (`prev.length >= len`, `d >= 0`).
2. **Trial:** assume them, check a copy of the body, and evaluate each at the
   body's end and at every `continue`, after the update clause.
3. **Repeat** with those that were proved until none drops out (at most six
   rounds, else give up).
4. **Drop the errors** the last trial doesn't report.

The body's own check is never re-run: it stands, with the weaker facts, and
only its error list changes. So the generated code doesn't depend on a trial.
A trial works on `clone_node` copies and an isolated status, and runs after the
real check, so whatever that declares program-wide already exists. A body that
declares functions or types, has an `async` block, or hides an outer name gets
no trial. Loops nested more than two deep inside a trial aren't tried again.

This is sound: each kept fact holds at entry and is proved again, from the kept
facts alone, on every path back to the top.

Two fixes it needed: `prev = mv curr` now carries what is known of
`curr.length` to `prev`, and `match` merges its arms' bounds as `if` does
(an arm's `i = 100` used to be lost after the match).

An exact field value a pass may break and restore (`if full { buf =
Buffer<int>(); buf.alloc_int(8) }`) is settled the same way for the code after
the loop (`keep_reset_paths`), unless a `break` could leave in between.

Some safe loops only passed because their counter started at a literal. The
prover now covers them: `q <= 16` bounds `i < q` below 16
(`literal_ceiling`), `if q > 16 { q = 16 }` gives `q <= 16`, and `i += step`
only goes up when `step >= 0` and the loop doesn't change it.

**Cost.** Checking the System library went from about 5.3 s to 5.5 s (5%), and
with the GUI library from 9.5 s to 9.8 s (4%): medians of six runs in one
process, where repeat runs differ by up to 2%. System has no loop that needs a
trial, so this is the entry scan and the copy of each body kept in case one is
needed.

## What the widening broke

Only code whose proof did rest on the first pass: Format's three digit loops
(part 2), the `while true` loop in both fannkuch-redux benchmarks, and four
tests: a slice whose start had no bound, a step that could be negative, a
position passed by `ref`, and a loop that raised its own limit. All but the
last, which only checks that it isn't vectorized, got a bound.

## Known limits

- The candidates are comparisons. A non-zero or disjointness fact that
  every pass keeps is still forgotten; guard it inside the loop.
- A fact is only a candidate if it was known before the loop. `i <= s.length`
  isn't found when the loop starts from `i = 0`.
