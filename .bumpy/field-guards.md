---
nomen-lang: patch
nomen: patch
---

Fix: a guard on one field no longer proves a constraint on another
BREAKING: check the field the constraint names: `if q.a < 10` before a call that needs `p.a < 10`
