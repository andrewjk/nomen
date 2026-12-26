---
nomen-lang: minor
nomen: minor
---

Fix: a call must prove a constraint like `b.length == a.length`, which was never checked
BREAKING: guard such a call with `if b.length == a.length`, or put the constraint on the caller too
