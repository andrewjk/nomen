# bool

## `struct bool: Stringable, Hashable, Equatable`

A boolean value (`true` or `false`)

**Members:**

- `func hash = (self, out uint)` — A hash of the value, so it can be a `Map` key or `Set` element.
- `func to_string = (self, mv out string)` — Converts this boolean to a string value (`"true"` or `"false"`)
