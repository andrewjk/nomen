# Tcp

## `mv struct Tcp`

A TCP socket. `Tcp.listen` opens a server socket and `accept` takes its connections;
`Tcp.connect` opens a client connection. `send`, `recv` and `recv_all` transfer data.

Waits never block a shared worker: inside a coroutine the task parks until the socket is
ready, and on a plain thread the call blocks. A `Tcp` owns its socket, which is closed
when the value goes out of scope (or by `close`); moving it moves the socket.

```
var server = Tcp.listen(8080, 128)
var conn = server.accept() !! return   // fails only when the task is cancelled
if conn.is_open() {
    const sent = conn.send("hello")
    conn.close()
}
```

**Members:**

- `var fd = -1` — The socket's file descriptor, or -1 when it is closed or failed to open.
- `var last_error = 0` — Why the last operation failed: 0 ok, 1 DNS lookup, 2 socket creation, 3 connect, 4 listen, 5 closed, 8 timed out, 9 cancelled (the task waiting in `send`, `recv` or `recv_all` was asked to cancel).
- `var timeout_ms = 0` — The longest, in milliseconds, that any one `send`, `recv` or `recv_all` call may take; 0 (the default) for no limit. A call that runs out of time fails (`send` returns false; `recv` and `recv_all` return what had arrived) and sets `last_error` to 8.
- `func #init = (ref self, int handle)` — Wrap an existing socket file descriptor.
- `func close = (ref self {})` — Close the socket now. Does nothing if it is already closed.
- `func is_open = (self, out bool)` — Whether the socket is open (`fd >= 0`).
- `func listen = (int port, int backlog, mv out Tcp)` — A server socket listening on `port` on all interfaces, with room for `backlog` pending connections. Check `is_open()` (or `last_error`) for success.
- `func accept = (ref self {}, mv out Tcp ! Cancelled)` — Wait for and return the next incoming connection. Fails with `Cancelled.cancelled` when the task waiting in it is asked to cancel; the connection is not open (`fd` -1, `last_error` 5) when the accept failed.
- `func connect = (string host, int port, mv out Tcp)` — Open a connection to `host` on `port`. Check `is_open()` (or `last_error == 0`) for success.
- `func connect = (string host, int port, int timeout_ms, mv out Tcp)` — Open a connection to `host` on `port`, giving up after `timeout_ms` milliseconds (0 for no limit; `last_error` is 8 when it ran out of time). The connection's `timeout_ms` starts as the same value.
- `func send = (ref self {}, string data, out bool)` — Send all of `data`, waiting while the send buffer is full. Returns false on error or cancellation.
- `func recv = (ref self {}, int max, mv out string)` — Receive up to `max` bytes, waiting until some arrive. Returns "" at end of stream, on error, or when cancelled (`last_error` 9).
- `func recv_all = (ref self {}, mv out string)` — Receive everything until the peer closes the connection (as `Connection: close` HTTP does).
