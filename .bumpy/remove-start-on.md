---
nomen-lang: minor
nomen: minor
---

!Feat: Coroutine.start_on(buf) is removed — it ran on a heap stack anyway

BREAKING: Coroutine(...).start_on(buf) is now an error; use Coroutine(...).start()
