---
nomen-lang: minor
nomen: minor
---

!Feat: typed Channel<T> for any element type (floats, structs, mv structs, payload enums)

BREAKING: Channel() is now Channel<T>() (e.g. Channel<uint64>()); send_string/receive_string are gone — use a Channel<string> with send/receive
