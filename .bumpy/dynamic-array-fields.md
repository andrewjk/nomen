---
nomen-lang: minor
nomen: minor
---

!Fix: a `T[]` struct field is a dynamic `Array<T>`, and its literal default builds an owned buffer

BREAKING: a `T[]` field (no length) needs an `mv struct`; spell `T[N]` for inline fixed-size storage
