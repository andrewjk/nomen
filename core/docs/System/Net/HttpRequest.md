# HttpRequest

## `mv struct HttpRequest`

An HTTP request received by a server, as read by `HttpConnection.read_request`. The
request line is split into `method`, `path` (without the query string), `query` (the
text after `?`, or "") and `version`; `body` holds the bytes the `Content-Length` header
announced. `header` looks a header up by name.

```
match conn.read_request() {
    case .ok(req) {
        if req.method == "POST" {
            const kind = req.header("content-type") ?? "text/plain"
            Console.write_line("\{req.path}: \{req.body.length} bytes of \{kind}")
        }
    }
    case .fail(e) -> Console.write_line("bad request")
}
```

**Members:**

- `var mv string method` — The request method, e.g. `GET` or `POST`.
- `var mv string path` — The request target without its query string, e.g. `/api/items`.
- `var mv string query` — The query string after `?` (without the `?`), or "" when there is none.
- `var mv string version` — The protocol version from the request line, e.g. `HTTP/1.1`.
- `var mv string body` — The request body ("" when there is none).
- `func header = (self, string name, out string?)` — The value of the header `name` (matched without regard to case), with surrounding spaces trimmed, or null when the request has no such header.
