---
nomen-lang: patch
nomen: patch
---

Fix: `f(mv res)` of a `match` case binding is an error naming `res.copy()`, not a double free
