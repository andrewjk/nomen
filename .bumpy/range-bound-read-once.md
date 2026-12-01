---
nomen-lang: patch
nomen: patch
---

Fix: a range's end is read once before the loop on every backend, not re-read each pass on C/aarch64
