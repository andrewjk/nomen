---
nomen-lang: patch
nomen: patch
---

Fix: passing an owned array to a `mv` parameter without `mv` is an error (it was freed twice)
