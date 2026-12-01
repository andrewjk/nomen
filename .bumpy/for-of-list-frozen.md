---
nomen-lang: minor
nomen: minor
---

!Fix: a for-of body can't change the List it iterates, and borrows its elements instead of copying
BREAKING: changing the iterated List inside for-of (push, pop, set, ref pass, assign) is an error
