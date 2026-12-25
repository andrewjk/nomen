# Channel

## `mv struct Channel<T: ChannelElement> : Drainable`

A typed, thread-safe queue for passing values between tasks: first in, first out.
`Channel<T>()` is unbounded; `Channel<T>(capacity)` holds at most `capacity` messages, and
`send` waits while it is full. `T` is a number type, `bool`, `char`, an enum, `string`, a
struct (`List`, `Map` and other owning structs move in), an array, a nullable or a `Box`.
`receive` waits until a message arrives (inside a coroutine it parks rather than blocking)
and returns it as a `Result`: `.fail(ChannelError.closed)` once the channel is closed and drained,
`.fail(ChannelError.cancelled)` if the waiting task is cancelled; `receive_for(ms)` also gives
up after `ms` milliseconds. Channels are the preferred way for
tasks to communicate.

**Members:**

- `func #init = (ref self {})` — An empty, unbounded channel.
- `func #init = (ref self, int capacity)` — An empty channel that holds at most `capacity` messages: `send` waits while it is full. `capacity` must be at least 1.
- `func send = (self, mv T value)` — Add `value` to the end of the queue. An unbounded channel never waits; a full bounded channel waits until a message is received (inside a coroutine it parks rather than blocking). A string is copied in (the sender keeps its own string). Sending on a closed channel, or on a full one that is closed while the sender waits, aborts the program.
- `func receive = (self, mv out T ! ChannelError)` — Wait until a message is available, then remove and return it. The receiver owns the value (a string is moved out of the channel). Returns `.fail(.closed)` once the channel is closed and every earlier message has been received, and `.fail(.cancelled)` if the waiting task is cancelled first.
- `func receive_for = (self, int ms, mv out T ! ChannelTimeoutError)` — Like `receive`, but gives up after `ms` milliseconds: returns `.fail(.timeout)` if no message arrives by then. `receive_for(0)` only checks, without waiting.
- `func close = (self)` — Close the channel: no more messages will be sent. Messages already queued are still received; after that, `receive` returns `.fail(.closed)`, and every task waiting on an empty channel wakes up with it. Sending on a closed channel aborts the program, and so does a send waiting on a full channel when it is closed. Closing twice is harmless.
- `func add_to = (self, ChannelSet set, out int)` — Add this channel to `set`, so `set.wait()` reports it when it holds a message, and return its index there (the first channel added is 0). The channel must outlive the set's waits.
