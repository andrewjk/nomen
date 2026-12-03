---
nomen-lang: minor
nomen: minor
---

!Feat: Channel.close(), for-of over a Channel, and receive() returns T ! ChannelError

BREAKING: Channel.receive() returns T ! ChannelError — handle it with `!! fallback`, `!` or `match`
