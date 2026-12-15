---
nomen-lang: minor
nomen: minor
---

!Feat: remove the nursery's race mode in favour of `Task.race`

BREAKING: `async(mode: race) { a.start(); b.start() }` is gone; write `const v = async { let Task.race(a.start(), b.start()) } !! fallback`, or `Task.race(...).wait()` for void tasks
