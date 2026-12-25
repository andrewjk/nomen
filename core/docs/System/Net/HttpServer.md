# HttpServer

## `mv struct HttpServer`

An HTTP/1.1 server socket. `HttpServer.listen` opens it and `accept` waits for the next
client, returning an `HttpConnection` to read the request from and respond on. Give each
connection its own coroutine so a slow client never holds up the others; the listening socket
closes when the value goes out of scope (or by `close`).

`HttpServer.listen_tls` serves HTTPS instead, with a PEM certificate chain and private key
(such as certbot's `fullchain.pem` and `privkey.pem`); the connections it accepts read and
write through TLS, and nothing else changes. On macOS the TLS is the system's
(Network.framework, TLS 1.2 and 1.3); on Linux it is OpenSSL, loaded at run time.

`reason_phrase` and `mime_type` are the lookups the responses use, for code that writes
its own.

```
func handle = (mv HttpConnection conn) {
    match conn.read_request() {
        case .ok(req) {
            var _ = conn.serve_file("public", req.path)
        }
        case .fail(e) {
            var _ = conn.respond_status(400)
        }
    }
}

pub func main = () {
    var server = HttpServer.listen(8080, 128)
    async {
        while true {
            var conn = server.accept() !! break   // fails once the task is cancelled
            if !conn.is_open() {
                continue
            }
            Coroutine(handle(mv conn)).start()
        }
    }
}
```

**Members:**

- `var last_error = 0` — Why `listen` or `listen_tls` failed: 0 ok, 4 the port could not be bound, 7 the certificate or key could not be loaded (or, on Linux, libssl is missing).
- `func close = (ref self {})` — Stop listening now. Does nothing if the socket is already closed. Connections already accepted carry on.
- `func is_secure = (self, out bool)` — Whether this server serves HTTPS (it was opened with `listen_tls`).
- `func is_open = (self, out bool)` — Whether the server is listening. `listen` returns a server that is not when the port could not be bound (it is in use, or needs privileges).
- `func listen = (int port, int backlog, mv out HttpServer)` — A server listening on `port` on all interfaces, with room for `backlog` connections waiting to be accepted. Check `is_open()` for success.
- `func listen_tls = (int port, int backlog, string cert_path, string key_path, mv out HttpServer)` — An HTTPS server listening on `port` on all interfaces, with room for `backlog` connections waiting to be accepted. `cert_path` is a PEM file holding the server's certificate followed by any intermediate certificates, and `key_path` a PEM file holding its private key (RSA or EC). Check `is_open()` for success, and `last_error` for why not. (On macOS the system's listener keeps its own queue of waiting connections, and `backlog` is not used.)
- `func accept = (ref self {}, mv out HttpConnection ! Cancelled)` — Wait for and return the next client connection. Fails with `Cancelled.cancelled` when the task waiting in it is asked to cancel; the connection is not open when the accept failed. On an HTTPS server the TLS handshake runs on the connection's first read or write, in whichever task has it, so a slow client never holds up the accept loop.
- `func reason_phrase = (int status, out string)` — The standard reason phrase for an HTTP status code (`404` → `Not Found`), or "" for a code it doesn't know.
- `func mime_type = (string path, out string)` — The `Content-Type` for a file name, by its extension (`.html` → `text/html; charset=utf-8`), or `application/octet-stream` for one it doesn't know.
