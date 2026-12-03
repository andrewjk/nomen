---
nomen-lang: minor
nomen: minor
---

!Feat: Channel.close(), and receive() returns T ! ChannelError instead of a zero value

BREAKING: Channel.receive() returns T ! ChannelError — handle it with `!! fallback`, `!` or `match`
