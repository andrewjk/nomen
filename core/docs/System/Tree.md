# Tree

## `mv struct Tree<T>: Enumerable<T>, SlotBorrowable<T>`

A binary tree of values. Nodes are identified by stable integer indices: `add` stores a
value as node `length()` (read it before adding), `set_left` / `set_right` attach children,
and -1 means "no node".

**Members:**

- `readonly int count: count >= 0 = 0` — The number of nodes.
- `func add = (ref self { lefts, parents, rights, values }, mv T value, out: self.count += 1)` — Store `value` as a new node with no parent or children; its index is the node count before the call.
- `func set_left = (ref self { lefts, parents }, int idx, int left, out: self.count += 0)` — Make node `left` the left child of node `idx` (and set its parent). Panics when an index is out of range.
- `func set_right = (ref self { parents, rights }, int idx, int right, out: self.count += 0)` — Make node `right` the right child of node `idx` (and set its parent). Panics when an index is out of range.
- `func left = (self, int idx, out int: out >= -1 && out < self.count)` — The left child of node `idx`, or -1. Panics when `idx` is out of range.
- `func right = (self, int idx, out int: out >= -1 && out < self.count)` — The right child of node `idx`, or -1. Panics when `idx` is out of range.
- `func parent_of = (self, int idx, out int: out >= -1 && out < self.count)` — The parent of node `idx`, or -1 for a root. Panics when `idx` is out of range.
- `func first = (self: self.count > 0, ref out T)` — The value of node 0. The tree must be provably non-empty.
- `func at = (self, int idx: idx >= 0 && idx < self.count, ref out T)` — The value of node `idx`. The index must be provably within `[0, count)`.
- `func at_or = (self, int idx, T fallback, ref out T)` — The value of node `idx`, or `fallback` when `idx` is out of range.
- `func at_or_panic = (self, int idx, ref out T)` — The value of node `idx`. Panics when `idx` is out of range.
- `func count_nodes = (self, int idx, out int)` — The number of nodes in the subtree rooted at node `idx` (0 for -1).
- `func length = (self, out int: out == self.count)` — The number of nodes.
