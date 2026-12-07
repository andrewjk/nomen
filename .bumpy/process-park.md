---
nomen-lang: minor
nomen: minor
---

!Feat: Process waits park coroutines; a cancelled wait kills output/status children
BREAKING: ProcessError has a new `cancelled` case — an exhaustive match on it needs one too
