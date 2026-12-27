# Map

## `mv struct Map<TK: Hashable + Equatable, TV>: Copyable, KeyBorrowable<TK, TV>, SlotWalkable`

A hash map from keys to values: `set` inserts or replaces, `get_or` / `get_or_panic` look
a key up, `has` tests for it and `remove` deletes it. Keys must be `Hashable` and
`Equatable`; values may be any type.

```
var ages = Map(["ana", 31], ["bo", 27])
ages.set("cy", 40)
const a = ages.get_or("dee", 0)
```

**Members:**

- `readonly int length: length >= 0 = 0` — The number of entries in the map.
- `func #init = (ref self, ...[TK, TV] pairs)` — A map holding the given `[key, value]` pairs: `Map<string, int>(["a", 1], ["b", 2])`, or `Map(["a", 1], ["b", 2])` with the types inferred from the first pair. With no pairs it is an empty map. A repeated key keeps its last value.
- `func set = (ref self { keys, used, values }, mv TK key, mv TV value)` — Store `value` under `key`, replacing (and freeing) any value already there. The key and value move into the map.
- `func add = (ref self { keys, used, values }, mv TK key, TV amount)` — Add `amount` to the value stored under `key`, storing `amount` when the key is absent: one probe for the counting shape `m.set(k, m.get_or(k, 0) + 1)`, which probes twice. The value type must be a number (an int or float type).
- `func get_or_insert = (ref self { keys, used, values }, mv TK key, func (out TV) make, ref out TV)` — The value stored under `key`, first storing `make()` there when the key is absent: one probe for the `if !m.has(k) { m.set(k, …) }` shape, which probes two or three times. `make` runs only on a miss.
- `func get = (self, TK key, ref out TV)` — The value stored under `key`, or a zero value (`0`, `""`, …) when the key is absent. Prefer `get_or` or `get_or_panic` when a missing key must be told apart from a stored zero.
- `func get_or = (self, TK key, TV fallback, ref out TV)` — The value stored under `key`, or `fallback` when the key is absent.
- `func get_or_panic = (self, TK key, ref out TV)` — The value stored under `key`. Panics with "key not found" when the key is absent.
- `func has = (self, TK key, out bool)` — Whether the map holds an entry for `key`.
- `func remove = (ref self { keys, used, values }, TK key)` — Delete the entry for `key`, freeing its key and value. Does nothing when the key is absent.
- `func copy = (self, out Map<TK, TV>)` — A deep copy: a new map with an independent copy of every key and value. Not available for class or trait keys or values.
- `func keys = (self, out List<TK>)` — A list holding a copy of every key, in no particular order (`sort` it for one).
- `func values = (self, out List<TV>)` — A list holding a copy of every value, in the order `keys` lists their keys.
