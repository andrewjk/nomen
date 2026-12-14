---
"nomen-lang": patch
"nomen": patch
---

Fix: aarch64 clamps on a zero-initialized local (`var n = 0; if n < 1 { n = 1 }`) read garbage
