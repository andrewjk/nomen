# List

## `mv struct List<T>: Viewable, Enumerable<T>, Indexable<T>, Appendable<T>, Copyable, SlotBorrowable<T>, SlotStorable<T>`

A growable, ordered list of values (`push`/`pop`/`at`)

**Members:**

- `readonly int length: length >= 0 = 0` — The number of elements in the list.
- `func push = (ref self { items }, mv T value, out: self.length += 1)` — Append `value` to the end of the list, growing the storage when it is full. The value moves into the list.
- `func pop = (ref self { items }, mv out T: self.length -= 1)` — Remove and return the last element. The list must not be empty (check `length` first).
- `func at = (self, int i: i >= 0 && i < self.length, ref out T)` — The element at index `i`. The index must be provably within `[0, length)`; use `at_or`, `at_or_null` or `at_or_panic` when it can't be proven at compile time.
- `func at_or = (self, int i, T fallback, ref out T)` — The element at index `i`, or `fallback` when `i` is out of range.
- `func at_or_panic = (self, int i, ref out T)` — The element at index `i`. Panics with "index out of range" when `i` is outside `[0, length)`.
- `func at_or_null = (self, int i, ref out T?)` — The element at index `i`, or `null` when `i` is out of range (`xs.at_or_null(i) ?? fallback`).
- `func slice = (self, int start: start >= 0, int end: end >= start && end <= self.length, out view T)` — A borrowed view of the elements in `[start, end)`. The view is only valid while the list is alive and not modified.
- `func set = (ref self { items }, int i: i >= 0 && i < self.length, mv T value, out: self.length += 0)` — Replace the element at index `i` with `value`. The index must be provably within `[0, length)`; use `set_or_panic` otherwise.
- `func set_or_panic = (ref self { items }, int i, mv T value, out: self.length += 0)` — Replace the element at index `i` with `value`. Panics with "index out of range" when `i` is outside `[0, length)`.
- `func contains = (self, T value, out bool)` — Whether the list holds an element equal (`==`) to `value`. The element type must define `==` (built-ins, enums, and structs with `#op_eq` or `Equatable`).
- `func index_of = (self, T value, out int: out >= -1 && out < self.length)` — The index of the first element equal (`==`) to `value`, or -1 when there is none. The element type must define `==`, as for `contains`.
- `func insert = (ref self { items }, int i: i >= 0 && i <= self.length, mv T value, out: self.length += 1)` — Insert `value` before the element at index `i`, shifting that element and the later ones up by one; an index of `length` appends. The value moves into the list. The index must be provably within `[0, length]`; use `insert_or_panic` otherwise.
- `func insert_or_panic = (ref self { items }, int i, mv T value, out: self.length += 1)` — Insert `value` before the element at index `i`, as `insert` does. Panics with "index out of range" when `i` is outside `[0, length]`.
- `func clear = (ref self { items }, out: self.length = 0)` — Remove every element. The storage is kept, so refilling the list allocates nothing.
- `func truncate = (ref self { items }, int n: n >= 0 && n <= self.length, out: self.length = n)` — Drop the elements from index `n` on, keeping the storage so that refilling the list allocates nothing.
- `func reverse = (ref self { items }, out: self.length += 0)` — Reverse the order of the elements, in place.
- `func sort = (ref self { items }, out: self.length += 0)` — Sort the elements from smallest to largest, in place. Equal elements keep their order. The element type must define `<`: numbers, `char`, `string`, and structs with `#op_cmp`. Use `sort_by` for any other type or order.
- `func sort_by = (ref self { items }, func (T a, T b, out bool) before, out: self.length += 0)` — Sort the elements in place so that `before(a, b)` is true whenever `a` must come before `b`. Elements that neither comes before keep their order.
- `func to_array = (self, out Array<T>: out.length == self.length)` — A new array holding a copy of every element, in order — for APIs that take an `Array<T>` (`Process` arguments, say). Elements are copied like `copy()`: strings get their own bytes, and a struct with a `copy()` goes through it.
- `func remove_at_or_panic = (ref self { items }, int i, mv out T: self.length -= 1)` — Remove the element at index `i` and return it, shifting later elements down by one. Panics with "index out of range" when `i` is outside `[0, length)`.
- `func copy = (self, out List<T>)` — A deep copy: a new list holding an independent copy of every element. Not available for class or trait element types.
