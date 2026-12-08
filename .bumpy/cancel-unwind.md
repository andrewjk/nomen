---
nomen-lang: minor
nomen: minor
---

!Feat: a cancelled task stops at its next while loop iteration, unwinding and running #destroy
BREAKING: code after a while loop in a cancelled task no longer runs; move cleanup into #destroy
