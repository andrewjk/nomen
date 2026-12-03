---
nomen-lang: minor
nomen: minor
---

!Feat: Task's runtime hooks move to TaskRuntime, and result_uint64 is deprecated

BREAKING: Task.pool_submit / Task.future_wait / future_result_uint64 / future_set_refs / future_release are now TaskRuntime.* (same signatures)
