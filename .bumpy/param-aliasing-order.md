---
nomen-lang: patch
nomen: patch
---

Fix: f(ref a, a) and f(ref b, b.items) are errors when the call could free what it borrows
BREAKING: such calls used to compile; pass a copy, or declare the fields the ref parameter displaces
