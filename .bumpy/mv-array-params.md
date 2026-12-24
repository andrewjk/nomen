---
nomen-lang: minor
nomen: minor
---

Fix: a `mv T[]` parameter owns its array, like `mv Array<T>`, so it can be returned or moved on

BREAKING: a fixed-size array of strings or owning structs can't be passed to one. Pass `xs.copy()`.
