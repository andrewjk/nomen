# HttpError

## `error HttpError`

The failure mode of an HTTP request.

```
var h = Http()
match h.get("http://example.com/") {
    case .ok(text) -> Console.write_line(text)
    case .fail(e) -> Console.write_line("failed")
}
```

Cases map from the request lifecycle: `dns` (hostname resolution failed),
`socket` (the socket could not be created), `connect` (the connection was
refused or timed out), `tls` (the TLS handshake failed, or the server's
certificate wasn't trusted), `other` (anything else).

**Members:**

- `case dns` — The host name couldn't be resolved.
- `case socket` — The socket couldn't be created.
- `case connect` — The connection was refused or timed out.
- `case tls` — The TLS handshake failed, or the server's certificate wasn't trusted.
- `case timeout` — The request took longer than the client's `timeout_ms`.
- `case other` — Any other failure.
