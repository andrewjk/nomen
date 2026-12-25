# ChannelTimeoutError

## `error ChannelTimeoutError`

Why `ChannelSet.wait_for` returned no channel, or `Channel.receive_for` no message.

```
match set.wait_for(100) {
    case .ok(i) -> Console.write_line("channel \{i} is ready")
    case .fail(e) {
        match e {
            case .timeout -> Console.write_line("nothing yet")
            case .closed -> Console.write_line("every channel is closed")
            case .cancelled -> Console.write_line("stopped")
        }
    }
}
```

`timeout` — no watched channel held a message before the time ran out.
`closed` — every watched channel was closed and drained.
`cancelled` — the waiting task was cancelled.

**Members:**

- `case timeout` — No watched channel held a message before the time ran out.
- `case closed` — Every watched channel was closed, and every message sent before the close has been received.
- `case cancelled` — The waiting task was cancelled before a message arrived.
