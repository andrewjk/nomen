---
nomen-lang: patch
nomen: patch
---

Fix: `const x = x.next()` in an inner scope reads the outer `x`, not the new one
