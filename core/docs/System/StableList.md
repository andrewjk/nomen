# StableList

## `mv struct StableList<T>: Enumerable<T>, Indexable<T>, StableIndexable, Appendable<T>, Copyable, SlotBorrowable<T>, SlotStorable<T>`

A grow-only list whose elements never move: a reference into it (`ref x = sl.at(i)`)
stays valid while more elements are pushed. Elements are added with `push` and can be
overwritten with `set` or dropped from the end with `truncate`, but not removed from the
middle.

**Members:**

- `readonly int length: length >= 0 = 0` — The number of elements in the list.
- `func push = (ref self { chunks, items, stage }, mv T value, out: self.length += 1)` — Append `value` to the end of the list. Existing elements never move, so references to them stay valid. The value moves into the list.
- `func at = (self, int i: i >= 0 && i < self.length, ref out T)` — The element at index `i`. The index must be provably within `[0, length)`; use `at_or`, `at_or_null` or `at_or_panic` when it can't be proven at compile time.
- `func at_or = (self, int i, T fallback, ref out T)` — The element at index `i`, or `fallback` when `i` is out of range.
- `func at_or_panic = (self, int i, ref out T)` — The element at index `i`. Panics when `i` is outside `[0, length)`.
- `func at_or_null = (self, int i, ref out T?)` — The element at index `i`, or `null` when `i` is out of range.
- `func set = (ref self { chunks, items, stage }, int i: i >= 0 && i < self.length, mv T value, out: self.length += 0)` — Replace the existing element at index `i` with `value`, freeing the old one. No element moves, so references to other elements stay valid.
- `func set_or_panic = (ref self { chunks, items, stage }, int i, mv T value, out: self.length += 0)` — Replace the element at index `i` with `value`. Panics with "index out of range" when `i` is outside `[0, length)`.
- `func truncate = (ref self { chunks, items, stage }, int n: n >= 0 && n <= self.length, out: self.length = n)` — Drop the elements from index `n` on, keeping the storage so that refilling the list allocates nothing.
- `func copy = (self, out StableList<T>)` — A deep copy: a new list holding an independent copy of every element. Not available for class or trait element types.
