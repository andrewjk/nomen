---
nomen-lang: patch
nomen: patch
---

Fix: `a = b.add(a)` on an owning type could free `a` before reading it; operators on them leaked
