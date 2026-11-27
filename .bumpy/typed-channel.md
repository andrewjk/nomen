---
nomen-lang: minor
nomen: minor
---

!Feat: Channel<T> — channels are typed; send and receive are checked against T

BREAKING: Channel() is now Channel<T>() (e.g. Channel<uint64>()); send_string/receive_string are gone — use a Channel<string> with send/receive
