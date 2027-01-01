# Graph

## `mv struct Graph<T>: Enumerable<T>, SlotBorrowable<T>`

A directed graph of values. Nodes and edges are identified by stable integer indices:
`add_node` stores a value as node `node_length()` and `add_edge` connects two nodes. Walk a
node's outgoing edges with `edges_of` and `next_edge` until -1.

**Members:**

- `readonly int node_count: node_count >= 0 = 0` — The number of nodes.
- `readonly int edge_count: edge_count >= 0 = 0` — The number of edges.
- `func add_node = (ref self { head_edge, values }, mv T value)` — Store `value` as a new node with no edges; its index is the node count before the call.
- `func add_edge = (ref self { edge_next, edge_target, head_edge }, int from, int to)` — Add a directed edge from node `from` to node `to`. Panics when an index is out of range.
- `func edges_of = (self, int node, out int: out >= -1 && out < self.edge_count)` — The first outgoing edge of `node`, or -1 when it has none. Follow `next_edge` for the rest. Panics when `node` is out of range.
- `func edge_target = (self, int e, out int: out >= 0 && out < self.node_count)` — The node edge `e` points to. Panics when `e` is out of range.
- `func next_edge = (self, int e, out int: out >= -1 && out < self.edge_count)` — The next outgoing edge after `e` from the same node, or -1. Panics when `e` is out of range.
- `func first = (self: self.node_count > 0, ref out T)` — The value of node 0. The graph must be provably non-empty.
- `func at = (self, int idx: idx >= 0 && idx < self.node_count, ref out T)` — The value of node `idx`. The index must be provably within `[0, node_count)`.
- `func node_length = (self, out int: out == self.node_count)` — The number of nodes.
- `func edge_length = (self, out int: out == self.edge_count)` — The number of edges.
