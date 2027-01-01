# Arena

## `struct ArenaRef<T>`

A copyable, non-mv handle to an `Arena<T>` slot. The generation makes a
reused slot distinguishable from the one this handle was issued for.

**Members:**

- `var index = -1` — The slot index (-1 for a null handle).
- `var generation = -1` — The slot generation this handle was issued for.
- `func is_null = (self, out bool)` — Whether this is a null handle (one that was never issued by an arena).

## `mv struct Arena<T>`

A generational arena: one owner of a set of `T` values, addressed by
copyable `ArenaRef<T>` handles.

**Members:**

- `readonly int free_count: free_count >= 0 = 0` — The number of freed slots available for reuse.
- `readonly int count: count >= 0 = 0` — The number of slots ever allocated (live or freed).
- `func #init = (ref self { free_indices, generations, values })` — A fresh arena with no slots.
- `func alloc = (ref self { generations, values }, mv T value, out ArenaRef<T>)` — Store `value` in a slot (reusing a freed slot when one is available) and return a handle to it.
- `func free = (ref self { free_indices, generations, values }, ArenaRef<T> handle)` — Relinquish the slot `handle` points at (its value is reclaimed), bumping the generation so every outstanding handle to that slot becomes stale.
- `func generation_of = (self, int index: index >= 0 && index < self.count, out int)` — The current generation of a slot index (raw; for `ArenaRef` bookkeeping).
- `func is_valid = (self, ArenaRef<T> handle, out bool)` — Whether `handle` still names a live slot.
- `func get = (self, ArenaRef<T> handle, ref out T)` — The value `handle` names. Panics on a stale handle (use-after-free is a bug, not a case — use `is_valid` / `get_or` when absence is expected).
- `func get_or = (self, ArenaRef<T> handle, T fallback, ref out T)` — The value `handle` names, or `fallback` when the handle is stale.
- `func set = (ref self { values }, ArenaRef<T> handle, mv T value)` — Replace the value `handle` names (same slot, same handle).
- `func count_all = (self, out int)` — The number of slots ever allocated (live + freed). Indices `0 .. count()` can be walked with `get_index`; freed slots return their stale value, so prefer `is_valid` + `get` when iterating handles.
- `func get_index = (self, int index: index >= 0 && index < self.count, out T)` — Raw slot access by index — for iteration over the index space. Does not generation-check; callers own the index bookkeeping.
