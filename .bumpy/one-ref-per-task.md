---
nomen-lang: minor
nomen: minor
---

Fix: a variable lent to a task by `ref` is that task's alone, and `ref int` tasks compile
BREAKING: a second task or the block using it is rejected; use another `async` block or `Locked<T>`
