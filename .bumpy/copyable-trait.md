---
nomen-lang: minor
nomen: minor
---

!Feat: `Copyable` trait marks the `copy()` the compiler calls for an `mv struct`'s deep copies

BREAKING: an `mv struct` that writes its own `copy()` must declare `: Copyable`
