---
nomen-lang: minor
nomen: minor
---

Feat: tests can expect a panic or a compile error, and one that checks nothing fails

BREAKING: a test that runs no check now fails; add a `t.expect` or `t.equal` to it
