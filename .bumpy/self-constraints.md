---
nomen-lang: minor
nomen: minor
---

Fix: a constraint on `self` is checked at every call
BREAKING: guard calls such as `list.first()`, or use `at_or`, when the value may be empty
