---
nomen-lang: patch
nomen: patch
---

Fix: `h?.p` on an owning struct field is rejected (use `?.copy()`) instead of double-freeing
