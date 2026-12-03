---
nomen-lang: minor
nomen: minor
---

!Feat: rename Fiber to Coroutine, so the lightweight spawn reads apart from Thread
BREAKING: Fiber is now Coroutine (Coroutine(f(x)).start(), Coroutine.yield(), is_coroutine())
