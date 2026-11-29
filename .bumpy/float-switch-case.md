---
nomen-lang: patch
nomen: patch
---

Fix: a float `<` switch case took the wrong arm on aarch64 (the peephole had no `mi` inverse)
