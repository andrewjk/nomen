# ChannelSet

## `class ChannelSet`

Waits on several channels at once, whatever their element types. Add each channel
with `ch.add_to(set)`, then `wait` returns the index of one holding a message.
Ready channels take turns, so a busy one cannot starve the others.

**Members:**

- `wait() -> int ! ChannelError` (the index of a channel holding a message; `.closed` once every channel is closed and drained, `.cancelled` if the waiting task is cancelled)
