# ChannelSet

## `class ChannelSet`

Waits on several channels at once, whatever their element types. Add each channel
with `ch.add_to(set)`, then `wait` returns the index of one holding a message
(`wait_for(ms)` gives up after `ms` milliseconds).
Ready channels take turns, so a busy one cannot starve the others.

**Members:**

- `wait() -> int ! ChannelError` (the index of a channel holding a message; `.closed` once every channel is closed and drained, `.cancelled` if the waiting task is cancelled)
- `wait_for(int ms) -> int ! ChannelTimeoutError` (like `wait`, but `.timeout` if no channel holds a message within `ms` milliseconds; a negative `ms` checks once without waiting)
