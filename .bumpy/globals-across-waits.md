---
nomen-lang: patch
nomen: patch
---

Fix: a view of a global, or a check on it, ends at a wait where another task can change it
BREAKING: code that kept one across a wait is an error; copy it before, or check again after
