# Set

## `mv struct Set<T: Hashable + Equatable>: Copyable, SlotWalkable`

A hash set of unique values: `add` inserts, `has` tests membership and `remove` deletes.
Elements must be `Hashable` and `Equatable`. Adding a value that is already present does
nothing.

```
var seen = Set<string>()
seen.add("a")
const fresh = !seen.has("b")
```

**Members:**

- `readonly int length: length >= 0 = 0` — The number of values in the set.
- `func add = (ref self { slots, used }, mv T value)` — Add `value` to the set. When an equal value is already present the set keeps one of the two (the length is unchanged). The value moves into the set.
- `func has = (self, T value, out bool)` — Whether the set contains a value equal to `value`.
- `func get = (self, T key, ref out T)` — The stored value equal to `key`, or a zero value when it is not in the set. Prefer `get_or` or `get_or_panic` when a missing value must be told apart from a stored zero.
- `func get_or = (self, T key, T fallback, ref out T)` — The stored value equal to `key`, or `fallback` when it is not in the set.
- `func get_or_panic = (self, T key, ref out T)` — The stored value equal to `key`. Panics when it is not in the set.
- `func remove = (ref self { slots, used }, T value)` — Remove the value equal to `value`, if present.
- `func copy = (self, out Set<T>)` — A deep copy: a new set with an independent copy of every value.
- `func to_list = (self, out List<T>)` — A list holding a copy of every value, in no particular order (`sort` it for one).
