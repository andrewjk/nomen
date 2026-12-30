# Json

## `struct Json`

JSON helpers. `parse` reads a document into a `JsonTree` and `stringify` writes one back
out; `serialize` / `deserialize` convert a single string to and from a JSON string literal.
To read or write a struct directly, use `json_decode_into` and `json_encode`.

```
var tree = JsonTree()
const root = Json.parse("[1, 2, 3]", ref tree)
const text = Json.stringify(ref tree, root)
```

**Members:**

- `func serialize = (string value, mv out string)` — `value` as a quoted JSON string literal: `"`, `\` and control characters are escaped (`\n`, `\t`, `\r`, `\b`, `\f`, otherwise `\u00XX`).
- `func deserialize = (string json, mv out string)` — The raw value of the JSON string literal `json` (quotes removed, escapes decoded).
- `func parse = (string s, ref JsonTree tree, out int)` — Parse the JSON document `s` into `tree` and return the index of its root node. `tree` is reset first, so any earlier document in it is discarded.
- `func stringify = (ref JsonTree tree, int root, out string)` — The JSON text of the node `root` in `tree` (and everything under it).

## `func json_decode_into<T> = (string text, ref T target)`

Decode the JSON object `text` into the struct `target`, field by field. A key matches a
field's name, or its `@rename("…")` value; `@skip` fields are ignored. Missing keys leave
the field as it was and unknown keys are skipped. Supports string, int, float and bool
fields, nested structs and `StableList<T>` arrays of those. A value of another kind than
its field (`null`, or a number for a string) is skipped, and so is one that breaks the
field's constraint, or that of a field it is compared with: the field stays as it was.
Keys can come in any order: in `{"low":30,"high":40}`, `low` is checked again once `high`
is set. An element of a named type that breaks the type's constraint is left out of its
list.

Decoding into the same value again refills it in place, reusing list storage.

## `func json_encode<T> = (ref T value, out string)`

Encode the struct `value` as a JSON object string. Keys are the field names, or their
`@rename("…")` values; `@skip` fields are left out. Supports the same field types as
`json_decode_into`. A float is written as `float.to_string` writes it, the shortest text
that decodes to exactly the same value (`0.1`, `1e-07`); infinities and NaN become `null`.
