---
nomen-lang: minor
nomen: minor
---

!Fix: `Channel<string>.send` takes an owned string variable with `mv`, like `List.push`

BREAKING: sending an owned string variable needs `send(mv s)`, or `send(s.copy())` to keep it
