# Http

## `mv struct Http`

A minimal HTTP/1.1 client built on Tcp, with `https://` over Tls (the
platform's TLS, checking the server's certificate). Construct an instance,
call `get`/`post`, then read the `status` field for the response's status
code. Fallible calls return a `Result` whose error side is an `HttpError`;
`status` is 0 when DNS resolution or the connection fails.

Inside a coroutine a request parks (freeing its worker) instead of blocking while it waits, so
the same `Http` code scales from one call to thousands of concurrent coroutines.

URLs may carry an explicit port (`http://host:8080/path`); the default is
80 (443 for `https://`) and the default path is `/`. A name and password
(`https://ann:secret@host/`) are sent as Basic authentication, unless an
`Authorization` header has been set. Something that isn't a URL (see `Url`) fails
with `HttpError.other`. `post` sends `body` with a
matching `Content-Length` and, unless a `Content-Type` header has been set, a
`Content-Type: application/x-www-form-urlencoded` header (set `default_content_type`
to false to send none); only the response body (after the blank header/body
separator line) is returned.

`put`, `patch`, `delete` and `send` (any method) work the same way. After a request,
`response_header` reads the response's headers (`response_header_list` lists them all); a `Transfer-Encoding: chunked` body is
decoded before it is returned.

`set_header` adds a header to every later request (replacing one of the same name),
so a JSON API call looks like:

```
var h = Http()
h.set_header("Content-Type", "application/json")
h.set_header("Authorization", "Bearer \{token}")
const reply = h.post("https://api.example.com/v1/items", "{\"name\":\"x\"}")
```

```
var h = Http()
match h.get("http://example.com/") {
    case .ok(body) -> Console.write_line(body)
    case .fail(e) -> Console.write_line("request failed")
}
const code = h.status
```

**Members:**

- `var status = 0` — The HTTP status code of the most recent response (e.g. 200), or 0 when the request failed.
- `var timeout_ms = 0` — The longest, in milliseconds, that a request may wait at each step (connecting and the handshake, sending, then reading the whole response); 0 (the default) for no limit. A request that runs out of time fails with `HttpError.timeout`.
- `var default_content_type = true` — Whether a request with a body and no `Content-Type` header set sends `Content-Type: application/x-www-form-urlencoded` (the default); false sends no `Content-Type` at all unless `set_header` adds one.
- `func response_header = (self, string name, out string?)` — The value of the most recent response's header `name` (matched without regard to case), with surrounding spaces trimmed, or null when the response had no such header (or the request failed).
- `func response_header_list = (self, out List<HttpHeader>)` — Every header of the most recent response, in the order the server sent them (empty when the request failed): for headers `response_header` can't single out, such as a repeated `Set-Cookie` or all the `x-amz-meta-` headers.
- `func set_header = (ref self { extra_headers }, string name, string value)` — Send the header `name: value` with every later request, replacing any header of the same name (matched without regard to case) set before. CR and LF characters are dropped from both, so a value can't smuggle in another header.
- `func remove_header = (ref self { extra_headers }, string name)` — Stop sending the header `name` (matched without regard to case).
- `func clear_headers = (ref self { extra_headers })` — Stop sending every header `set_header` added.
- `func has_header = (self, string name, out bool)` — Whether a header named `name` (matched without regard to case) has been set.
- `func get = (ref self { response_headers }, string url, out Result<string, HttpError>)` — Send a GET request to `url`. `.ok(body)` with the response body (and `status` set), or `.fail(HttpError)` (with `status` 0).
- `func post = (ref self { response_headers }, string url, string body, out Result<string, HttpError>)` — Send a POST request to `url` with `body` as its payload (form-encoded unless a `Content-Type` header has been set). `.ok(body)` with the response body (and `status` set), or `.fail(HttpError)` (with `status` 0).
- `func send = (ref self { response_headers }, string method, string url, string body, out Result<string, HttpError>)` — Send a request with any `method` (e.g. "PUT", "DELETE", "HEAD") to `url`, with `body` as its payload ("" for none; a body, or a POST, PUT or PATCH, gets a `Content-Length` and the default form `Content-Type` unless one has been set). `.ok(body)` with the response body (and `status` set), or `.fail(HttpError)`.
- `func put = (ref self { response_headers }, string url, string body, out Result<string, HttpError>)` — Send a PUT request to `url` with `body` as its payload (see `send`).
- `func patch = (ref self { response_headers }, string url, string body, out Result<string, HttpError>)` — Send a PATCH request to `url` with `body` as its payload (see `send`).
- `func delete = (ref self { response_headers }, string url, out Result<string, HttpError>)` — Send a DELETE request to `url` (see `send`).
