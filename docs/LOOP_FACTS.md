# Loop facts: checking a loop body for every pass

> **The design, as it was made for 0.19.** The files and tests that this names were those of a compiler in TypeScript, and are
> gone. [SPEC.md](../SPEC.md) says what the language does now, and the compiler is in [`compiler/`](../compiler/README.md).

A loop body is checked once but runs many times, so a fact from before the
loop may be used in the body only if every pass keeps it. Otherwise an index
can be proved from a value that holds on the first pass alone:

```
var chars = Array<int>.with(0, 4)
var count = 0
var m = 10
while m > 0 {
    chars.set(count, 1)   // count == 0 only on the first pass
    count += 1
    m -= 1
}
```

The backends emit unchecked loads and stores for proved indices, so a wrong
proof here writes past the end of the array.

Tests: test/loop_facts.test.ts and test/branch_facts.test.ts.

## Entry: forget what the loop could change

`widen_loop_entry` (src/check/utils/loop_facts.ts) runs on the body's status
before the body is checked. The loop condition is then narrowed into the
widened status, so `while j < n` still gives `j < n` inside the body. A
one-way mover keeps the side it can't cross: `count += 1` from 0 keeps
`count >= 0`. That holds only while the variable can't wrap round to the other
side, so it must be a counter: 64 bits wide, started near zero, and moved only by
small literal steps (`is_counter`, src/check/utils/overflow.ts). Facts on anything the loop doesn't touch flow in unchanged.

It reads the unchecked body. The post-loop forgetting
(`forget_loop_changed_paths`) can't be used here, because it reads marks that
checking the body leaves on its calls. It covers:

- assigned variables, including ones passed by `ref`;
- field paths that are assigned, passed by `ref`, or changed by a method: a
  receiver's method is looked up by name, one that only grows a length keeps
  its lower bounds, and one that can't be found changes everything;
- the length a string or heap array was made with, which sits on its type;
- what a name stands for (`const n = xs.length`), non-zero and disjointness
  facts.

A rejected access that the pre-loop facts would have proved says so: "'i'
changes in this loop, so what was known before the loop may not hold here".

## Induction: recover what every pass keeps

Some forgotten facts do hold each time round, such as the length of two equal
arrays that the body swaps. `settle_trial` (src/check/utils/loop_induction.ts)
recovers them. It only runs when the body's own check left an unproven access:

1. **Candidates:** the pre-loop facts the widened status no longer proves, each
   as a comparison (`prev.length >= len`, `d >= 0`). A variable that starts as
   another's value (`var hi = xs.length`) gives a bound on each side.
2. **Trial:** assume them, check a copy of the body, and evaluate each at the
   body's end and at every `continue`, after the update clause.
3. **Repeat** with those that were proved until none drops out (at most six
   rounds, else give up).
4. **Drop the errors** the last trial doesn't report.

This is sound: each kept fact holds at entry and is proved again, from the kept
facts alone, on every path back to the top.

The trial needs a copy because checking rewrites the AST (it hoists temps,
attaches allocations and desugars `for` loops), so a checked body can't be
checked again. The body's own check stands, with the weaker facts, and only its
error list changes, so the generated code never depends on a trial. A trial
runs after the real check, on an isolated status, so whatever the body declares
program-wide already exists.

### Stored values

`var found = -1`, then `found = i` in the loop: no fact from before the loop says
`found < xs.length`, but it was true then and it is true of `i`. So the body's own
check notes the bounds of each value it stores in an outer integer
(`record_loop_store`), and those that also held before the loop join the
candidates (`note_stores`).

These are also wanted after the loop. `keep_stored_facts` keeps one if the trial
settled on it and it holds at every way out: at each `break`, and once the
condition has run, which may change something itself. The cost is a trial for a
loop that stores a bounded value, though not for one that only steps a counter.

### A counter after its loop

`while j < s.length && …; j += 1` leaves `j <= s.length`, whichever way it ends: one
step from below the limit reaches it at most. `limits_reached` keeps that if it held
before the loop, `j` has no other assignment, and nothing assigns a name in the limit.
A loop that changes the list itself forgets it again (`forget_loop_changed_paths`).

A body that declares functions or types, has an `async` block, or hides an
outer name gets no trial. Loops nested more than two deep inside a trial aren't
tried again.

`keep_reset_paths` settles an exact field value the same way for the code after
the loop, where a pass may break and restore it (`if full { buf =
Buffer<int>(); buf.alloc_int(8) }`), unless a `break` could leave in between.

## Null state: check again with the null

Null state works the other way round, because dropping a null error would leave
the read half-checked. The body is checked as if nothing changed. If a pass can
end with a variable null, `check_null_entry` checks a copy that starts with it
null and reports what that finds. A body that gets no trial starts with every
nullable it assigns possibly null.

## Known limits

- The candidates are comparisons. A non-zero or disjointness fact that every
  pass keeps is still forgotten; guard it inside the loop.
- A fact is only a candidate if it was known before the loop. `i <= s.length`
  isn't found when the loop starts from `i = 0`. (A bound on a value that the loop
  stores, other than by a step like `i += 1`, is one too.)
