---
nomen-lang: minor
nomen: minor
---

Fix: a container's `length` or `count` can't be set from outside, which let indexes out of bounds
BREAKING: `xs.length = 0` is an error: use `clear`, `pop` or `push`
