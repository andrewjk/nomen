# HttpRequestError

## `error HttpRequestError`

Why `HttpConnection.read_request` could not read a request.

```
match conn.read_request() {
    case .ok(req) -> Console.write_line(req.path)
    case .fail(e) -> Console.write_line("bad request")
}
```

**Members:**

- `case closed` — The client closed the connection before sending a whole request.
- `case malformed` — The request line or a header could not be parsed.
- `case too_large` — The request head or body is larger than the server accepts.
- `case timed_out` — The client took longer than the connection's `timeout_ms` to send a whole request.
- `case cancelled` — The task reading the request was asked to cancel.
