---
nomen-lang: patch
nomen: patch
---

Fix: a nullable `mv struct` local runs `#destroy` on `= null` and frees once on reassign (aarch64)
