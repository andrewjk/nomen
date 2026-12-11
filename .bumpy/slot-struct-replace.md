---
nomen-lang: patch
nomen: patch
---

Fix: assigning a struct through `ref v = xs.at(i)` replaces the element instead of leaking it
