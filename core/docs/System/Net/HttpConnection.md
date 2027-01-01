# HttpConnection

## `mv struct HttpConnection`

One client connection accepted by an `HttpServer`. `read_request` reads and parses the
next request; `respond`, `respond_status` and `serve_file` write a complete response.
A connection serves requests one after another for as long as the client keeps it alive
(`keep_alive`). It closes when the value goes out of scope (or by `close`); moving it
moves the socket, so a connection can be handed to its own fiber.

A connection from an HTTPS server (`HttpServer.listen_tls`) reads and writes through TLS;
its handshake runs on the first read or write, and a client that fails it reads as
closed.

Waits never block a shared worker: inside a fiber the task parks until the socket is
ready, and on a plain thread the call blocks. No wait lasts past `timeout_ms`, so a
client that stalls (or never finishes its TLS handshake) can't hold a connection open.

```
var server = HttpServer.listen(8080, 128)
var conn = server.accept() !! return
while conn.keep_alive() {
    match conn.read_request() {
        case .ok(req) {
            var _ = conn.respond(200, "text/plain; charset=utf-8", "you asked for \{req.path}\n")
        }
        case .fail(e) {
            break
        }
    }
}
```

**Members:**

- `var max_head = 16384` — The largest request head (request line and headers) `read_request` accepts, in bytes.
- `var max_body = 1048576` — The largest request body `read_request` accepts, in bytes.
- `var timeout_ms = 30000` — How long, in milliseconds, `read_request` waits for a whole request (the TLS handshake, head and body together), and `send` or `recv` waits for the client. 0 waits as long as it takes.
- `func close = (ref self {})` — Close the connection now. Does nothing if it is already closed.
- `func is_secure = (self, out bool)` — Whether the connection is encrypted (it came from an HTTPS server).
- `func is_open = (self, out bool)` — Whether the connection is open. An `accept` that was cancelled or failed returns a connection that is not.
- `func send = (ref self {}, string data, out bool)` — Send all of `data`, waiting while the send buffer is full. Returns false when the client has gone away.
- `func recv = (ref self { pending }, int max, mv out string)` — Receive up to `max` bytes, waiting until some arrive. Returns "" when the client has closed the connection, or sent nothing for `timeout_ms`.
- `func read_request = (ref self { pending }, out HttpRequest ! HttpRequestError)` — Read the next request: the head up to its blank line, then its body — as many bytes as `Content-Length` gives, or the chunks of a `Transfer-Encoding: chunked` body, decoded. A client that sent `Expect: 100-continue` gets a `100 Continue` before the body is read. Bytes past the request (a pipelined next request) wait for the next call.
- `func keep_alive = (self, out bool)` — Whether the connection takes another request after the response to this one: the client allowed keep-alive and nothing has failed or closed it. A handler can serve requests with `while conn.keep_alive() { ... }` around `read_request` and a response.
- `func respond = (ref self {}, int status, string content_type, string body, out bool)` — Send a complete response with `status`, a `Content-Type` of `content_type` and `body`. It says `Connection: keep-alive` when the request allowed another after it (see `keep_alive`), and `Connection: close` otherwise. Returns false when the client has gone away.
- `func respond_status = (ref self {}, int status, out int)` — Send a plain-text response whose body is the status's reason phrase (`404 Not Found`). Returns `status`, so a handler can `return conn.respond_status(404)`.
- `func serve_file = (ref self {}, string root, string path, out int)` — Serve the file at `path` (a request path such as `/css/site.css`) from the folder `root`, with its `Content-Type` taken from its extension. A path ending in `/` serves that folder's `index.html`. Returns the status sent: 200, 404 when there is no such file, or 403 for a path that is not absolute or would climb out of `root` (`..`). Percent-escapes are not decoded, so `%2e%2e` names a file literally.
