---
nomen-lang: patch
nomen: patch
---

Fix: C backend leaked (a ?? b) or (a + b) string receivers of a method call such as .to_lowercase()
