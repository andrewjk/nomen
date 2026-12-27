---
nomen-lang: patch
nomen: patch
---

Fix: an escape such as `\n` counted as two bytes, so `at` could read past a string's end
