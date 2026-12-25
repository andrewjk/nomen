# Tls

## `mv struct Tls`

A TLS client connection. `Tls.connect` opens it (checking the server's certificate
against the system's trusted roots and the host name), `send` and `recv_all` transfer
data, and the connection closes when the value goes out of scope (or by `close`).

Waits never block a shared worker: inside a coroutine the task parks until the connection is
ready, and on a plain thread the call blocks.

```
var conn = Tls.connect("example.com", 443)
if conn.is_open() {
    const sent = conn.send("GET / HTTP/1.1\r\nHost: example.com\r\nConnection: close\r\n\r\n")
    const reply = conn.recv_all()
}
```

**Members:**

- `var last_error = 0` — Why the last operation failed: 0 ok, 1 DNS lookup, 2 socket creation, 3 connect, 7 TLS handshake or certificate, 8 timed out.
- `var timeout_ms = 0` — The longest, in milliseconds, that any one `send` or `recv_all` call may take; 0 (the default) for no limit. A call that runs out of time fails (`send` returns false, `recv_all` returns what had arrived), sets `last_error` to 8, and ends the connection.
- `func close = (ref self {})` — Close the connection now. Does nothing if it is already closed.
- `func is_open = (self, out bool)` — Whether the connection is open.
- `func connect = (string host, int port, mv out Tls)` — Open a TLS connection to `host` on `port`. Check `is_open()` (or `last_error == 0`) for success.
- `func connect = (string host, int port, int timeout_ms, mv out Tls)` — Open a TLS connection to `host` on `port`, giving up when the connection and handshake take more than `timeout_ms` milliseconds (0 for no limit; `last_error` is 8 when it ran out of time). The connection's `timeout_ms` starts as the same value.
- `func send = (ref self {}, string data, out bool)` — Send all of `data`. Returns false on error or cancellation.
- `func recv_all = (ref self {}, mv out string)` — Receive everything until the peer closes the connection (as `Connection: close` HTTP does).
