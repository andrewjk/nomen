---
nomen-lang: patch
nomen: patch
---

Fix: `pool.at(i).text += f()` could read freed memory when `f` changes that text
