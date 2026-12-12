---
nomen-lang: patch
nomen: patch
---

Fix: a thread waiting on a channel or task runs queued coroutines itself, cutting handoffs up to 3×
