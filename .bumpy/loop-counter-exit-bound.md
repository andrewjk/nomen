---
nomen-lang: patch
nomen: patch
---

Fix: after while j < N; j += 1, the counter is known to be at most N, so it can index after the loop
