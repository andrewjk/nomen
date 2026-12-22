---
nomen-lang: patch
nomen: patch
---

Fix: index proofs no longer use a value a match arm, a skipped switch or a ref call replaced
BREAKING: an index proved only by such a stale value is an error; guard the access
