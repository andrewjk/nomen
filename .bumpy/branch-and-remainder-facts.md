---
nomen-lang: patch
nomen: patch
---

Fix: a list changed in one branch, or `a % n` of a negative `a`, no longer proves an index
BREAKING: guard an index again after a branch that changes its list, and check `a >= 0` for `a % n`
