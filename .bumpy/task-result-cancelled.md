---
nomen-lang: minor
nomen: minor
---

!Feat: Task.result() returns T ! Cancelled; a fallible task's errors join Cancelled in one set
BREAKING: handle result() like any Result: `t.result() !! fallback`, `t.result()!`, or a match
