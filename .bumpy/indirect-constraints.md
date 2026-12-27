---
nomen-lang: minor
nomen: minor
---

Fix: constraints can't be lost by calling through a function value or a trait
BREAKING: wrap a constrained function in one that checks; put a method's constraint on its trait
BREAKING: `at` and `set` can't be called through `Indexable` or `Enumerable`: take a `List<T>`
