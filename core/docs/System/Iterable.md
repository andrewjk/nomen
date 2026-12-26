# Iterable

## `trait Iterable<T>`

A trait for types whose items a `for x of` loop asks for one at a time

**Members:**

- `func has_next = (self, out bool)` — Whether there is another item.
- `func next = (ref self {}, out T)` — The next item, moving past it. Only called after `has_next` gives true.
