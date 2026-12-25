# Indexable

## `trait Indexable<T>`

A trait for collections whose elements can be read and replaced by index

**Members:**

- `func at = (self, int i, ref out T)` — The element at index `i`.
- `func set = (ref self, int i, mv T value)` — Replace the element at index `i` with `value`, leaving every other element where it is.
- `func set_or_panic = (ref self, int i, mv T value)` — Replace the element at index `i` with `value`, like `set`, but check `i` at runtime: panics when it's out of range.
