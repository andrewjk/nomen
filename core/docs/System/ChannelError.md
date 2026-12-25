# ChannelError

## `error ChannelError`

Why `Channel.receive` returned no message.

```
match ch.receive() {
    case .ok(v) -> Console.write_line("\{v}")
    case .fail(e) {
        match e {
            case .closed -> Console.write_line("no more messages")
            case .cancelled -> Console.write_line("stopped")
        }
    }
}
```

`closed` — the channel was closed and every message sent before that has been received.
`cancelled` — the waiting task was cancelled before a message arrived.

**Members:**

- `case closed` — The channel was closed, and every message sent before the close has been received.
- `case cancelled` — The waiting task was cancelled before a message arrived.
