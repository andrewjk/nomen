# Loop facts: checking a loop body for every iteration

Status: design, not implemented. Tracks FOLLOWUP.md, "Loop bodies see
first-iteration facts".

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

At the start of `check_while_loop_node` and `check_for_loop_node`, after
the body's status is cloned and before the condition is checked, apply to
that clone what is applied after the loop today:

- `forget_loop_assigned_bounds(loop, body_status, condition)`, and
- `forget_loop_changed_paths(loop, body_status)`.

The condition is then narrowed into the widened status as now, so
`while j < n` still gives `j < n` inside the body. One-way movers keep
their preserved side: `count += 1` from 0 keeps `count >= 0`.

Two details:

- **Open ends are absent, not `Infinity`.** The post-loop forgetting
  writes `Infinity`/`-Infinity` so the numeric interval keeps both ends.
  Inside the body, write `undefined` instead (or finish part 1 first, so
  `Infinity` is safe). Otherwise the comparison bug decides first.
- **Only what the loop assigns is widened.** Facts on variables and paths
  the loop doesn't touch still flow in unchanged, so the common case
  (`for i of 0..xs.length` reading `xs`) is unaffected.

This is the breaking change: group A code becomes an error. The message
should say why, since "cannot be verified" alone reads like a prover
limit. When the failing index mentions a loop-assigned variable, add:
"`count` changes in this loop, so its value before the loop isn't known
here; bound it in the loop condition or guard the access".

### 4. Keep facts that hold on every iteration (induction)

Widening forgets too much for group D: a fact can hold at every loop entry
even though the body assigns the variable. The edit distance's
`prev.length == len` is one: each pass swaps two arrays of length `len`.

The standard way to recover such facts is to check that each one is
re-established by the body:

1. **Candidates:** the pre-loop facts that widening removed (on assigned
   variables and changed paths), each written as a condition
   (`prev.length == len`, `count < chars.length`, …).
2. **Trial pass:** assume every candidate at entry, check the body (and
   the `for` update or `while` update) with diagnostics discarded, and
   evaluate each candidate at the body's end and at every `continue`.
3. **Keep** the candidates that evaluate to `true` at all of those points.
   If any were dropped, repeat from step 2 with the survivors. The set
   only shrinks, so this stops within one pass per candidate. In practice
   it takes one or two.
4. **Real pass:** check the body once more with the surviving candidates
   added to the widened entry facts, keeping diagnostics.

This is sound, as each kept fact holds at entry and is preserved by
every path back to the top. It is also precise for the swap case, provided
the checker carries `curr`'s length fact through `prev = mv curr`. Open
question 1 below is whether it does today.

**Cost.** A loop costs one pass today. With induction it costs 1 + k
passes (k trial passes), and a nested loop's body is checked again for
each pass of the loop around it. To keep the common case at one pass, run
the trial passes only when the widened real pass reports a bounds error
mentioning a candidate's variables. Most loops never trigger it: none of
the 532 SPEC and README examples would. A depth cap (say, induction only
on the innermost two loops of a nest) bounds the worst case.

**Re-checking is not free in this compiler.** The check pass rewrites the
AST as it goes: it hoists temps (`hoist_branching_target`), attaches
allocations, desugars `for` loops and scopes conditions. Re-running
`check_block_node` on an already-checked body is not idempotent. Each
trial pass must therefore run on a copy, from `clone_node` (used by
`check_mono_method` for the same reason) and a `clone_status`, with the
real pass on the original nodes. The trial pass also must not record
cross-function side effects (monomorphizations, library-function check
caches, warnings). That needs a "dry" flag on the status, checked where
those are recorded, and is the bulk of the work in this part.

## Rollout

- Parts 1 and 2: one commit each, no bump file beyond a `Fix:` for part 1
  (it changes messages and proves more).
- Part 3: `!Fix:` with a `BREAKING:` line in the bump file: an index proved
  only from a variable's value before a loop is now an error; guard it or
  bound it in the loop condition. Add guards to the group A code
  (fannkuch-redux's `while true` loop and the first `while_loop`
  view-adapter test); the rest of the failures are fixed by parts 1
  and 4.
- Part 4: can land with part 3 or right after. The edit-distance tests
  stay red between them if it lands after, so landing them together is
  simpler.

## Test plan

- The three programs above become errors, with the new note.
- A `for`-loop counter, a `while` counter with `+=`, a `-=` mover, a
  non-unit assignment (`i = n * 7`), a variable assigned only in a nested
  loop, and one assigned only after a `continue`.
- Facts on unassigned variables still prove (`for i of 0..xs.length` reading
  `xs.at(i)`).
- Induction: the swap (edit distance), a counter reset at the end of each
  pass (`k = 0`), and a fact one path breaks (must be dropped).
- Part 1 rules each get their own positive and negative tests in
  test/flow_bounds.test.ts, including the `Infinity`-end comparison.
- A cold full-suite time check: part 4 must stay within the 15-minute budget.
- Time the System library check (the canonical program
  `test/system_lib_worker.ts` parses and checks) before and after parts 3
  and 4, median of five cold runs (`NOMEN_CACHE_SALT` set to something new
  each time). Record both numbers in the commit discussion; a rise of more
  than 5% needs a reason before it lands.

## Open questions

1. **Does `prev = mv curr` carry `curr`'s path facts to `prev`?** If not,
   induction can't keep `prev.length == len`, and the edit distance needs
   that first.
2. **Which facts count as candidates?** Variable ranges and
   `upper_bound_exprs` are straightforward. Path facts (`xs.length`) and
   `disjoint_with` need a way to be written as conditions.
3. **Should part 3 warn first?** A release where the widened check runs
   alongside and warns where it differs would give users a cycle to add
   guards. It costs a second body pass for every loop for that release.
