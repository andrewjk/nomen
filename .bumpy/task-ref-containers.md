---
nomen-lang: patch
nomen: patch
---

Fix: a function's signature alone decides whether it can keep a task
BREAKING: passing a task and an outer `ref` container to a function that doesn't store it is an error; drop the `ref` if it only reads
