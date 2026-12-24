---
nomen-lang: patch
nomen: patch
---

Fix: binding a returned `T[]` to a second name is an error, like any heap array

BREAKING: `var q = make(); var w = q` no longer copies. Write `mv q` or `q.copy()`.
