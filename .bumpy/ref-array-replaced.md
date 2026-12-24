---
nomen-lang: patch
nomen: patch
---

Fix: giving a `ref T[]` parameter a whole new array is an error, not a silent no-op

BREAKING: `s = [9]` on such a parameter no longer compiles; use `s.set(i, value)` or return the array.
