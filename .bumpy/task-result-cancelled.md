---
nomen-lang: minor
nomen: minor
---

!Feat: Task.result() returns T ! Cancelled; Task.check_cancelled()! exits a cancelled task's loop
BREAKING: handle result() like any Result: `t.result() !! fallback`, `t.result()!`, or a match
