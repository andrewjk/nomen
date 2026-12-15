---
nomen-lang: minor
nomen: minor
---

!Feat: a started task belongs to its `async` block (`AsyncScoped`): `.start()` needs one

BREAKING: `.start()` outside an `async` block (top-level `main` code too) no longer compiles; wrap it in `async { ... }`, take a `ref Nursery pool`, or use `.detach()`
