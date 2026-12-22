---
nomen-lang: patch
nomen: patch
---

Fix: a variable set to null in a branch, loop pass or nullable call may be null after it
BREAKING: reading through it without a check is an error; test it for null, or use `?.` or `??`
