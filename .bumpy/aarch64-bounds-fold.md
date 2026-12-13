---
nomen-lang: patch
nomen: patch
---

Fix: aarch64 folds `i >= 0 && i < buf.cap` into one compare; Buffer.alloc panics on a negative size
