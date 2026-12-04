---
nomen-lang: minor
nomen: minor
---

!Feat: named arguments in calls (f(1, unit = "box")); nursery options are named with '=' too

BREAKING: `async(timeout: 500, mode: race)` and `Nursery(timeout: …)` are now spelled with `=`: `async(timeout = 500, mode = race)`
