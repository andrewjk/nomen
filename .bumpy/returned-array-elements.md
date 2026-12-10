---
nomen-lang: patch
nomen: patch
---

Fix: an `Array<T>` returned by any function frees its owning elements, not just `copy`/`to_array`'s
