---
nomen-lang: minor
nomen: minor
---

!Feat: fallible tasks build on aarch64; dropping or never reading a task's error is an error
BREAKING: a statement .start(), pool.start(...) or .detach() of a fallible call is now an error
