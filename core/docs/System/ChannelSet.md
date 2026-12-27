# ChannelSet

## `mv struct ChannelSet`

Waits on several channels at once. Add each channel with `ch.add_to(set)` (any element
types; the first added is index 0), then `wait` returns the index of one holding a message,
and the caller receives from it. Channels take turns, so a busy one cannot starve the others.
`wait` returns `.fail(ChannelError.closed)` once every channel is closed and drained,
and `.fail(ChannelError.cancelled)` if the waiting task is cancelled. `wait_for(ms)` also
gives up after `ms` milliseconds.

**Members:**

- `func #init = (ref self {})` — A ChannelSet watching no channels.
- `func add<T> = (self, Channel<T> ch, out int)` — Add `ch` to this set and return its index there (the first channel added is 0); the same as `ch.add_to(set)`. The channel must outlive the set's waits.
- `func wait = (self, out int ! ChannelError)` — Wait until a watched channel holds a message, and return its index. Inside a coroutine this parks rather than blocking. Returns `.fail(.closed)` once every watched channel is closed and drained (closed channels are skipped until then), and `.fail(.cancelled)` if the waiting task is cancelled. With other receivers on the same channel, the message may be gone by the time this task receives — the receive then waits.
- `func wait_for = (self, int ms, out int ! ChannelTimeoutError)` — Like `wait`, but gives up after `ms` milliseconds: returns `.fail(.timeout)` if no watched channel holds a message by then. `wait_for(0)` only checks, without waiting.
