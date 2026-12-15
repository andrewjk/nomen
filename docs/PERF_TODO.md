# PERF_TODO — open runtime, library and compiler performance work

What's left from the two performance plans (`PERF_PLAN.md`, Oct–Nov 2026, and
`PERF_PLAN_2.md`, ideas from the .NET performance series, Dec 2026). Their
landed items are recorded in [PERF.md](PERF.md) and
[bench/IMPROVEMENTS.md](../bench/IMPROVEMENTS.md). Code comments still cite
them by item number ("PERF_PLAN item 15"); read them from git history with
`git show 6e17a461:docs/PERF_PLAN.md`. Open aarch64 codegen work is in
[ASM_TODO.md](ASM_TODO.md), and the benchmark comparison with Go, Rust and
Zig is in [PERFORMANCE.md](PERFORMANCE.md).

## Measuring

Record before/after as ratios measured in the same session, built and run
interleaved. Absolute times from agent shells are not comparable with an
interactive terminal: allocation-heavy code has read 35–60% slower there,
while pure compute measured the same (FOLLOWUP.md, "Context measurement
hazard"). A ratio is also misleading when the change moves code between
clock-bound and latency-bound work: the allocator attempt's −22%/−31% was
exactly that, and vanished on performance cores
([scratch/ALLOCATOR_PLAN.md](scratch/ALLOCATOR_PLAN.md)).

## Open items

Ordered by expected win per unit of effort.

| Item (old number)                                                                   | Effort | Expected win           | Note                                                                                  |
| ----------------------------------------------------------------------------------- | ------ | ---------------------- | ------------------------------------------------------------------------------------- |
| StableList 24/32-byte pair stores + bulk `copy` (14r/17br)                          | S      | Small, aarch64 only    | Waiting for a hot chunked-storage workload; clang already handles the C side.         |
| In-place push through index/call receivers: `rows.at(0).items.push(Ctor(...))` (2r) | S–M    | About −50% per site    | No booked workload; scope it to slot-borrowing receivers.                             |
| Enum payloads built in place for method-call arguments: `Res.ok(seed.copy())` (7r)  | S–M    | Small                  | Needs a per-argument heap classifier in the C backend.                                |
| Enum case conversions at argument, return and container sites (13(3) remainder)     | S–M    | Feature completion     | Also: drop the `as Res.ok` runtime check where flow already proves the case.          |
| Trait-field packing gap + `_has` flag grouping (12r)                                | S–M    | Tiny                   | No System struct is affected today.                                                   |
| Struct `view`: field access through a view value (4r)                               | L      | Possibly large         | Borrowed reads measured −30%; this is a language-design question first.               |
| True variable-stride enum arrays + whole-enum runtime-variable mode (13(1,4))       | L      | Large where it applies | Case types already cut RSS by 49% on the shape; variable stride needs packed storage. |
| Async paths audit (16)                                                              | ?      | Unknown                | Coroutine/Task/Channel/Nursery spawning allocates and copies; no bench exercises it.  |
| Trait devirtualization extensions (11r)                                             | —      | —                      | Blocked on trait fields, or needs a different analysis.                               |

### Branch rewrites and peepholes (PERF_PLAN_2 item 6, partly landed)

- `&&`/`||` chains → `ccmp`. The asm validator doesn't support `ccmp` yet.
- Membership in a small constant set → one bit test against a mask. The
  whitespace-test kernel is the case both of these would help.
- `match` over constant strings → switch on length, then first byte, then one
  comparison.
- Default-then-overwrite selects (`var x = false; if c { x = true }`)
  canonicalized to one conditional select.
- Adjacent stores → `stp`.

### Stack allocation of non-escaping temporaries (PERF_PLAN_2 item 7, partly landed)

- The other `_param_N` hoists: an operator operand (`a + [1, 2]`), a receiver
  or row argument, and nested arrays.
- A capturing lambda bound to a local and only ever passed as a borrow
  (`const f = () => ...; pick(f)`) is still a heap closure: it needs an
  escape check on the local.
- Larger arrays, or a length known only at run time (alloca with a cap).

## Rejected — don't re-suggest

- A faster allocator (slab/bump): built, measured neutral on performance cores
  on every bench, reverted ([scratch/ALLOCATOR_PLAN.md](scratch/ALLOCATOR_PLAN.md)).
- Map/Set `remove` bulk `move_range` (−52% on its shape, but lru pays +2–6%)
  and tombstone deletion for Map/Set (trades the removal scan for
  permanently dirtier tables).
- Donors for enums with data, and a `String.replace_first` donor: by-design
  copies, nothing to win.
- Adjacent `str`/`ldr` elimination and write-only-slot elimination (unsound at
  text level), `Buffer.data` pointer LICM (no win), dead-move elimination
  (measured regression, ships off), x15 reservation, d0–d7 float params,
  `append_string` naked-inline (−8% regex-redux), and node pooling in bench
  sources (excluded for fairness). Receipts in PERF.md's Rejected table and
  bench/IMPROVEMENTS.md.
- GC tuning, JIT tiering, write barriers (no counterpart), and profile-guided
  devirtualization or layout (needs a profiling build).
