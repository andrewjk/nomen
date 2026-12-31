---
nomen-lang: patch
nomen: patch
---

Fix: `main` can't return a value
BREAKING: `pub func main = (out int)` is an error; end with `Process.exit(code)` instead
