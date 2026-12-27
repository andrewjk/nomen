# LinkedList

## `mv struct LinkedList<T>: Enumerable<T>, SlotBorrowable<T>`

A doubly-linked list of values. Nodes are identified by stable integer indices: `add`
stores a value as node `length()` (read it before adding), `set_next` / `set_previous` link
nodes, and -1 means "no node".

**Members:**

- `var int head = -1` — The index of the first node added, or -1 when the list is empty.
- `readonly int count: count >= 0 = 0` — The number of nodes.
- `func add = (ref self { nexts, prevs, values }, mv T value, out: self.count += 1)` — Store `value` as a new, unlinked node; its index is the node count before the call. The first node added becomes `head`. The value moves into the list.
- `func set_next = (ref self { nexts, prevs }, int idx, int next, out: self.count += 0)` — Link node `next` after node `idx` (also setting `next`'s previous link to `idx`). Pass -1 for no next node. Panics when either index is out of range.
- `func set_previous = (ref self { nexts, prevs }, int idx, int prev, out: self.count += 0)` — Link node `prev` before node `idx` (also setting `prev`'s next link to `idx`). Pass -1 for no previous node. Panics when either index is out of range.
- `func next_at = (self, int idx, out int: out >= -1 && out < self.count)` — The node after node `idx`, or -1 at the end. Panics when `idx` is out of range.
- `func previous_at = (self, int idx, out int: out >= -1 && out < self.count)` — The node before node `idx`, or -1 at the start. Panics when `idx` is out of range.
- `func first = (self: self.count > 0, ref out T)` — The value of node 0. The list must be provably non-empty.
- `func at = (self, int idx: idx >= 0 && idx < self.count, ref out T)` — The value of node `idx`. The index must be provably within `[0, count)`.
- `func at_or = (self, int idx, T fallback, ref out T)` — The value of node `idx`, or `fallback` when `idx` is out of range.
- `func at_or_panic = (self, int idx, ref out T)` — The value of node `idx`. Panics when `idx` is out of range.
- `func at_or_null = (self, int idx, ref out T?)` — The value of node `idx`, or `null` when `idx` is out of range.
- `func length = (self, out int: out == self.count)` — The number of nodes.
