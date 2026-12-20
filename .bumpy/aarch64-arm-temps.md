---
nomen-lang: patch
nomen: patch
---

Fix: aarch64 leaked a string used by a nested `if` inside an arm, as in `-> 1 + (if …)`
