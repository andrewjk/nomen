# JsonTree

## `mv struct JsonTree`

A parsed JSON document, as filled in by `Json.parse`. Nodes are addressed by integer index
(-1 means "none"); create one tree and reuse it across documents, since each parse resets
it.

Each node has a kind (`get_kind`): 0 null, 1 true, 2 number, 3 string, 4 array, 5 object,
6 false. Numbers and strings carry their text (`get_text`); a number also carries its
parsed value (`get_number`, `is_integer`, `get_int`), which `Json.stringify` writes. An array's `get_child` is its
first element and each element's `get_next` is the one after it. An object's `get_child`
is its first key (a string node); a key's `get_val` is its value and its `get_next` is the
next key.

**Members:**

- `func alloc_node = (ref self { nodes, arena }, out int)` — Append a fresh null node and return its index.
- `func reset = (ref self { nodes, arena })` — Discard every node, leaving an empty tree. `Json.parse` calls this itself.
- `func set_text = (ref self { nodes, arena }, int idx, mv string text)` — Set node `idx`'s text to `text`, which moves into the tree (pass `s.copy()` to keep the original).
- `func set_int = (ref self {}, int idx, int value)` — Make node `idx` the number `value` (an integer).
- `func set_number = (ref self {}, int idx, float value)` — Make node `idx` the number `value`.
- `func take_text = (ref self { nodes, arena }, int idx, ref StringBuilder sb {})` — Set node `idx`'s text to the contents of `sb`, leaving the builder empty.
- `func set_kind = (ref self {}, int idx, int val)` — Set node `idx`'s kind (see the type's description for the codes).
- `func set_child = (ref self {}, int idx, int val)` — Set node `idx`'s first child (first array element or first object key), or -1 for none.
- `func set_next = (ref self {}, int idx, int val)` — Set the sibling after node `idx`, or -1 for none.
- `func set_val = (ref self {}, int idx, int val)` — Set the value node for the object key `idx`.
- `func get_kind = (self, int idx, out int)` — Node `idx`'s kind: 0 null, 1 true, 2 number, 3 string, 4 array, 5 object, 6 false.
- `func get_text = (self, int idx, out string)` — A copy of node `idx`'s text (a string's value or a number's digits); "" when it has none.
- `func get_text_view = (self, int idx, out view string)` — A borrowed view of node `idx`'s text without copying it; "" when it has none. The view is invalidated when the tree is reset or reused for another parse, or when any node's text is set.
- `func is_integer = (self, int idx, out bool)` — True when number node `idx` holds an integer (`get_int`); false for any other number and any other kind.
- `func get_int = (self, int idx, out int)` — Number node `idx`'s value as an int (a float value is truncated); 0 for other kinds.
- `func get_number = (self, int idx, out float)` — Number node `idx`'s value as a float; 0.0 for other kinds.
- `func get_child = (self, int idx, out int)` — Node `idx`'s first child (first array element or first object key), or -1 for none.
- `func get_next = (self, int idx, out int)` — The sibling after node `idx` (next array element or next object key), or -1 for none.
- `func get_member = (self, int obj, string key, out int)` — The value node of the member named `key` in object node `obj`, or -1 when the object has no such key or `obj` is not an object. With duplicate keys, the first one wins.
- `func get_val = (self, int idx, out int)` — The value node of the object key `idx`.
