---
nomen-lang: minor
nomen: minor
---

Fix: a global can't be used before it is set

BREAKING: a call that runs before a global it uses is set is an error; declare the global above it
