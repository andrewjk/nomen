# Array

## `struct Array<T>: Viewable`

A fixed-length array of values, created with a literal (`[1, 2, 3]`) and addressable by index

**Members:**

- `const int length: length >= 0` — The number of elements. Fixed when the array is created.
- `func #init = (self, ...T items)` — An array holding `items` in order (what an array literal like `[1, 2, 3]` creates).
- `func at = (self, int index: index >= 0 && index < self.length, ref out T)` — The element at `index`. The index must be provably within `[0, length)`; use `at_or`, `at_or_null` or `at_or_panic` when it can't be proven at compile time.
- `func first = (self: self.length > 0, ref out T)` — The first element. The array must be provably non-empty.
- `func set = (ref self {}, int index: index >= 0 && index < self.length, T value)` — Replace the element at `index` with `value`. The index must be provably within `[0, length)`.
- `func at_or = (self, int index, T fallback, ref out T)` — The element at `index`, or `fallback` when `index` is out of range.
- `func at_or_panic = (self, int index, ref out T)` — The element at `index`. Panics when `index` is outside `[0, length)`.
- `func at_or_null = (self, int index, ref out T?)` — The element at `index`, or `null` when `index` is out of range (`arr.at_or_null(i) ?? fallback`).
- `func at_end = (self, ref out T)` — The last element. The array must not be empty.
- `func slice = (self, int start: start >= 0 && start <= self.length, int end: end >= start && end <= self.length, out view T)` — A borrowed view of the elements in `[start, end)`, without copying. The view may not outlive the array and is invalidated if the array is reassigned.
- `func with = (T value, int count: count >= 0, out Array<T>: out.length == count)` — A new array of `count` elements, each a copy of `value` (`Array.with(0, 10)`).
- `func copy = (self, out Array<T>: out.length == self.length)` — A new heap array holding the same elements. String elements are deep-copied (each slot gets its own bytes); other elements are copied by value.
- `func add = (self, Array<T> other, out Array<T>: out.length == self.length + other.length)` — A new array holding this array's elements followed by `other`'s (the `+` operator). Elements are copied like `copy()`: strings get their own bytes, and a struct with a `copy()` goes through it.
- `func mul = (self, int count, out Array<T>)` — A new array holding this array's elements repeated `count` times (the `*` operator); a count below 1 gives an empty array. Elements are copied like `copy()`.
