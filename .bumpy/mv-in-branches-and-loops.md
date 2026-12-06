---
nomen-lang: patch
nomen: patch
---

Fix: a mv inside an if, switch, match arm or loop body is tracked; later uses are rejected
BREAKING: using a variable after an if/switch/match arm moved it, or moving one in a loop body without re-initializing it, is now an error; re-initialize it or move it once.
