---
nomen-lang: patch
nomen: patch
---

Fix: C builds accept a string comparison after `&&` within `||`, as in `a || b && x.s < y.s`
