---
nomen-lang: patch
nomen: patch
---

Fix: a check on one field (`p.i >= 1`) can't prove a read that uses another (`xs.at(p.j - 1)`)
