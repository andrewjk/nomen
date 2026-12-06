---
nomen-lang: patch
nomen: patch
---

Fix: `x = (a + b) % m` assigns the modulo on aarch64 (the sum was stored and the `%` dropped)
