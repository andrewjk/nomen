---
nomen-lang: patch
nomen: patch
---

Fix: coroutines on the C backend switch without a syscall on arm64, making handoffs up to 2× faster
