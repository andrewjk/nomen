# Enumerable

## `trait Enumerable<T>`

A trait for collections that can be iterated with `for x of collection`

**Members:**

- `func at = (self, int i, ref out T)` — The element at index `i`. Conformers bound `i` by one of their own int fields: `int i: i >= 0 && i < self.length`.
