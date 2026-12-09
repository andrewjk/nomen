---
nomen-lang: minor
nomen: minor
---

!Feat: `ref out T` lends a result; plain `out T` is always owned, whatever the method is named

BREAKING: string element reads (`at`, `get`, `get_or_panic`, …) are borrows invalidated by a mutation of their container: `.copy()` one to keep it
