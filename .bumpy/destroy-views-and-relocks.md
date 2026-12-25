---
nomen-lang: minor
nomen: minor
---

Fix: reject `#destroy` reading a `view` field, and a helper that relocks a lock its caller holds
BREAKING: keep an owned copy of anything `#destroy` reads from a `view` field
