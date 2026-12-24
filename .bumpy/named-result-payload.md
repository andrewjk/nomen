---
nomen-lang: minor
nomen: minor
---

Fix: taking an owned value out of a named result no longer frees it twice

BREAKING: `r !! x`, `r!` and a match arm that moves the value need `mv r` when the value is move-only.
