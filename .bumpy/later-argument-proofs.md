---
nomen-lang: minor
nomen: minor
---

Fix: `at(xs, 0, drop(ref xs))` is rejected: a later argument may undo what a constraint relied on
BREAKING: call the function that changes the list first, then check the index and pass the result
