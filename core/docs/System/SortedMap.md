# SortedMap

## `mv struct SortedMap<TK: OrderedElement, TV>: Copyable, KeyBorrowable<TK, TV>, SlotWalkable`

A map that keeps its entries in key order: a loop, `keys` and `values` go from the smallest
key to the largest, and it can find the first, last and nearest keys. Looking a key up,
storing and removing take time proportional to the logarithm of the length; use `Map` when
the order doesn't matter.

The key can be any type `<` orders: a number, `char`, `string`, or a struct with
`#op_cmp`. Two keys are the same when neither comes before the other.

```
var stock = SortedMap(["pear", 3], ["apple", 7])
for [name, count] of stock {
    Console.write_line("\{name}: \{count}")   // apple, then pear
}
const next = stock.key_after("apple")   // "pear"
```

**Members:**

- `readonly int length: length >= 0 = 0` — The number of entries in the map.
- `func #init = (ref self, ...[TK, TV] pairs)` — A map holding the given `[key, value]` pairs, as for `Map`. A repeated key keeps its last value.
- `func set = (ref self { keys, tree, values }, mv TK key, mv TV value)` — Store `value` under `key`, replacing (and freeing) any value already there. The key and value move into the map; a key that equals one already there is dropped.
- `func add = (ref self { keys, tree, values }, mv TK key, TV amount)` — Add `amount` to the value stored under `key`, storing `amount` when the key is absent. The value type must be a number (an int or float type).
- `func get_or_insert = (ref self { keys, tree, values }, mv TK key, func(out TV) make, ref out TV)` — The value stored under `key`, first storing `make()` there when the key is absent. `make` runs only on a miss. Bind the result by reference to change the stored value in place, as for `Map`.
- `func get_or = (self, TK key, TV fallback, ref out TV)` — The value stored under `key`, or `fallback` when the key is absent.
- `func get_or_panic = (self, TK key, ref out TV)` — The value stored under `key`. Panics with "key not found" when the key is absent.
- `func has = (self, TK key, out bool)` — Whether the map holds an entry for `key`.
- `func remove = (ref self { keys, tree, values }, TK key)` — Delete the entry for `key`, freeing its key and value. Does nothing when the key is absent.
- `func clear = (ref self { keys, tree, values })` — Remove every entry. The storage is kept, so refilling the map allocates nothing.
- `func first_key = (self, ref out TK?)` — The smallest key, or `null` when the map is empty.
- `func last_key = (self, ref out TK?)` — The largest key, or `null` when the map is empty.
- `func key_from = (self, TK key, ref out TK?)` — The smallest key that is `key` or comes after it, or `null` when there is none.
- `func key_after = (self, TK key, ref out TK?)` — The smallest key that comes after `key`, or `null` when there is none. `key` itself needn't be in the map.
- `func key_up_to = (self, TK key, ref out TK?)` — The largest key that is `key` or comes before it, or `null` when there is none.
- `func key_before = (self, TK key, ref out TK?)` — The largest key that comes before `key`, or `null` when there is none. `key` itself needn't be in the map.
- `func copy = (self, out SortedMap<TK, TV>)` — A deep copy: a new map with an independent copy of every key and value. Not available for class or trait values.
- `func keys = (self, out List<TK>)` — A list holding a copy of every key, from the smallest to the largest.
- `func values = (self, out List<TV>)` — A list holding a copy of every value, in the order of their keys.
