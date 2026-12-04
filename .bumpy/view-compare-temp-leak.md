---
nomen-lang: patch
nomen: patch
---

Fix: comparing an owned string temp to a view (`list.at_or_panic(i) == key`) no longer leaks it
