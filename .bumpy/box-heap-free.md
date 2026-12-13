---
nomen-lang: patch
nomen: patch
---

Fix: a struct's destroy frees its Box children with a plain free (no empty-string/literal checks)
