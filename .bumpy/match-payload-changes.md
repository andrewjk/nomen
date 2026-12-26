---
nomen-lang: minor
nomen: minor
---

Fix: changing a struct or enum `match` payload changes the matched value
BREAKING: to change the payload of an element, bind it first (`ref x = xs.at(i)`), then match `x`
BREAKING: read a payload before you replace the matched variable, not after
