---
nomen-lang: minor
nomen: minor
---

!Feat: Task.result() returns T ! Cancelled; Task.check_cancelled()! and Task.sleep_ms()! stop loops
BREAKING: handle result() like any Result: `t.result() !! fallback`, `t.result()!`, or a match
