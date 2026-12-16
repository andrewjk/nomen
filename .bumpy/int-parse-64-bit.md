---
nomen-lang: patch
nomen: patch
---

Fix: `int.parse` reads the full 64-bit range on C, and follows `atoll` on JS instead of panicking
