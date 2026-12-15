---
nomen-lang: minor
nomen: minor
---

!Feat: leaving an `async` block early (`return`, `!`, `break`, `continue`) cancels its tasks

BREAKING: a task still running when the block is left early is cancelled instead of awaited; read its result first
