# Nomen 0.17: HTTPS, an HTTP server, and a lot more correctness

0.17 puts Nomen on the network properly. `Http` fetches `https://` URLs and
the new `HttpServer` serves HTTP/1.1 and HTTPS from the standard library.
Pattern matching got guards, or-patterns, nested patterns and ranges. A
language server is new, so any editor gets hovers, completions and
diagnostics. Underneath that are about 60 correctness fixes and a round of
aarch64 performance work.

There are eight breaking changes. Most are places where the compiler used
to copy or share something silently and now asks you to spell it. Each
error message names the fix, and the migration notes at the end show each
one before and after.

## Headline features

### HTTPS client

`Http` fetches `https://` URLs over the platform's TLS: Network.framework on
macOS, OpenSSL on Linux, loaded at run time. Certificates and host names
are verified, and the port defaults to 443. The new `Tls` type gives you a
raw TLS connection when you need one.

### `HttpServer`

The standard library now includes an HTTP/1.1 server in `System::Stream`:

```nomen
import System
import System::Stream

func handle = (mv HttpConnection conn) {
    conn.timeout_ms = 5000
    while conn.keep_alive() {
        match conn.read_request() {
            case .ok(req) {
                var _ = conn.respond(200, "text/plain", "Hello from \{req.path}\n")
            }
            case .fail(e) {
                var _ = conn.respond_status(400)
            }
        }
    }
}

pub func main = () {
    var server = HttpServer.listen_tls(8443, 128, "fullchain.pem", "privkey.pem")
    async {
        while true {
            var conn = server.accept()
            if !conn.is_open() {
                break
            }
            Fiber(handle(mv conn)).start()
        }
    }
}
```

- **One fiber per connection.** Waits park the fiber, never a worker, so a
  slow client doesn't hold up the others.
- **Keep-alive and pipelining.** HTTP/1.1 keeps the connection unless the
  client sends `Connection: close`. HTTP/1.0 keeps it only when the client
  asks.
- **Chunked request bodies and `Expect: 100-continue`.** A request that
  sends both `Content-Length` and `Transfer-Encoding` is refused, since
  that combination is used to smuggle requests past proxies.
- **Timeouts.** `timeout_ms` (default 30 s) bounds each request, the TLS
  handshake included, so a stalled client can't hold a connection open.
- **HTTPS from PEM files.** `listen_tls` takes a certificate chain and key,
  such as certbot's `fullchain.pem` and `privkey.pem`. On macOS it uses
  Network.framework with TLS 1.2 and 1.3. On Linux it uses OpenSSL.
- **Helpers.** `serve_file` serves static files with the right MIME type.

`demos/http_server` builds a static-file and JSON server on it in about 300
lines.

### Pattern matching

- match guards: `case .circle(r) && r > 10 -> ...`
- or-patterns: `case .dns, .connect -> ...`
- nested and struct patterns
- range patterns: `case 80..90 -> ...`, `case 90..=100 -> ...`

### A language server

`nomen lsp` speaks LSP over stdio, so any editor can use it. The VS Code
extension is now its client, and doc comments show up in hovers.

### Early exits and git dependencies

- `x ?? return`, `x !! return`, and `break` / `continue` in the same spot.
- `nomen install` and `nomen update` fetch package dependencies from git,
  pinned in `package.lock.jsonc`.

## Language

- Enums, error enums included, take methods and conform to traits.
- Generic methods. Nullable and array types work as type arguments.
- `#op_cmp` defines ordering for a type.
- Guards narrow types in the `else` arm, across `||`, through `!` and in
  `while` conditions.
- for-of works over views, over call results like `l.copy()`, and over
  fixed-array fields.
- A range's end is read once, before the loop.
- Declaring the same local twice in one scope is an error.

## Library

- New: `Process` (run programs without a shell, capture output, pipe
  stdin, kill), `Crypto` (`Sha256`, `HmacSha256`), `Base64` / `Hex`, `Tls`,
  and `HttpServer`.
- `Channel<T>` is typed and carries any element type.
- `Map.add`. Maps and Sets keep one control word per slot.
- Doc comments across `System` and `Controls`, shown in `nomen docs`, in
  hovers and on the site's API reference.

## Tooling

- `nomen docs --json` writes the structured API model.
- `--release` builds the C backend at `-O3`.
- aarch64 binaries keep internal labels out of the symbol table, so
  profilers show function names.
- `nomen format` drops redundant type annotations.
- A missing import is reported once per file, naming the import to add.

## Performance

- **aarch64:** nbody is about 14% faster from dropping dead float values
  and frame stores, and about 3% more from float pairs no longer stalling
  on a sqrt or divide.
  pidigits, lru and edigits are 4–6% faster.
- **BigInt:** faster division for large numbers.
- `Box<T>(make_t(...))` builds the result straight in the box.
- Faster loops, hashing, Maps and JSON scanning.

## Fixes

About 60 correctness fixes, mostly:

- aarch64: float registers, loop variables, generic field layout, fixed
  arrays, string returns
- the JS backend: constructors, captures, nested generics
- array ownership and leaks
- a detached daemon still running when `main` returns no longer crashes
- the C backend's output compiles cleanly under `clang -Wall`

## Known issues

- **Linux TLS has had little testing.** The OpenSSL client and server
  paths have been tested by building for Linux on macOS against Homebrew's
  libssl, but not on a real Linux machine yet.

## Migrating from 0.16

### `HttpError` has a `tls` case

A `match` that covers every `HttpError` case needs an arm for the new
`tls` case (or a `case _`):

```nomen
// 0.16
func describe = (HttpError e, out string) {
    return match e {
        case .dns -> "unknown host"
        case .socket -> "no socket"
        case .connect -> "connection refused"
        case .other -> "something else"
    }
}
// Error: Non-exhaustive match: missing cases tls

// 0.17
func describe = (HttpError e, out string) {
    return match e {
        case .dns -> "unknown host"
        case .socket -> "no socket"
        case .connect -> "connection refused"
        case .tls -> "certificate or handshake problem"
        case .other -> "something else"
    }
}
```

### Nullable call results must be checked

A binding initialized from a call that returns `T?`, or from a `?.` chain,
may be null. Reading it without a check is now an error. Test it with
`!= null`, or read it through `??` or `?.`:

```nomen
// 0.16
const n = find(names, "ann")
Console.write_line(n.to_uppercase())
// Error: Variable 'n' may be null

// 0.17
const n = find(names, "ann")
if n != null {
    Console.write_line(n.to_uppercase())
}
Console.write_line(find(names, "bob") ?? "nobody")
```

### `Channel` takes an element type

`Channel()` is now `Channel<T>()`, and `send_string` / `receive_string`
are gone. Use a `Channel<string>` with `send` and `receive`:

```nomen
// 0.16
var ch = Channel()
ch.send_string("hi")
Console.write_line(ch.receive_string())

// 0.17
const ch = Channel<string>()
ch.send("hi")
Console.write_line(ch.receive())
```

### `Array<T>` fields need an `mv struct`

A plain `struct` is copyable, and a copy would share the array's buffer.
An `Array<T>` field now has to live in an `mv struct`, which owns the
buffer and frees it:

```nomen
// 0.16
struct Samples {
    var Array<int> values
}
// Error: 'Samples' cannot be Copyable — field 'values' owns heap memory

// 0.17
mv struct Samples {
    var Array<int> values
}
```

Store a fresh array in the field, or move a local in with `mv`.

### A for-of loop can't change the List it iterates

Pushing, popping, setting, passing by `ref` or assigning to the List
inside its own for-of loop is an error. The loop borrows the elements
instead of copying them. Collect the changes and apply them after the loop,
or loop over the indices (`for i of 0..l.length`):

```nomen
// 0.16
for x of l {
    if x == 1 {
        l.push(10)
    }
}
// Error: cannot change 'l' while a for-of loop iterates it

// 0.17
var extra = List<int>()
for x of l {
    if x == 1 {
        extra.push(10)
    }
}
for x of extra {
    l.push(x)
}
```

### Binding a heap array says whether it moves or copies

`const w = q` on an `Array<T>` used to share the buffer between the two
names. Say which you mean: `mv q` transfers it, `q.copy()` copies it:

```nomen
// 0.16
var q = Array.with(0, 4)
const w = q
// Error: Binding 'q' to 'w' would share its buffer

// 0.17
const q = Array.with(0, 4)
const c = q.copy()
const w = mv q
```

### `System` internals are `internal`

About 180 storage fields and helpers that were documented as internal are
now marked `internal`. Examples are `List.items`, `Map.used`,
`Task.future`, `Channel.mu`, `File.raw_open` and `Container`'s layout
buffers. Code outside `System` can't reach them, so use the public methods:

```nomen
// 0.16
Console.write_line("\{l.items.length}")
// Error: Can't access internal field: items

// 0.17
Console.write_line("\{l.length}")
```

### Owning a List element of an mv struct, or passing an mv enum

Reading an mv struct out of a `List` or `Map` by value used to copy it
silently. Now take a `.copy()`, or bind the element in place with `ref`.
Likewise, a named mv enum passed to an `mv` parameter needs `mv` (to move
it) or `.copy()` (to keep it):

```nomen
// 0.16
const t = teams.at(0)
// Error: cannot copy 'Team' out of a List by value — it owns heap
//   resources; use .copy(), or bind the element in place with 'ref'
const msg = Message.text("hi")
keep(msg)
// Error: Missing 'mv' keyword for mv parameter 'm'

// 0.17
const t = teams.at(0).copy()
ref first = teams.at(0)
const msg = Message.text("hi")
keep(mv msg)
```

## The short version

Three tweets plus a code sample.

**1.**

> Nomen 0.17 is on the network: `Http` fetches `https://` URLs over the
> platform's TLS, and the new `HttpServer` serves HTTP/1.1 and HTTPS from
> PEM files: keep-alive, chunked bodies, timeouts, one fiber per
> connection. TLS 1.3 on macOS.

**2.**

> Pattern matching grows up: guards (`case .rect(w, h) && w == h`),
> or-patterns, nested and struct patterns, and ranges. Early exits read
> top to bottom: `const req = conn.read_request() !! return`. And
> `nomen lsp` brings hovers and completions to any editor.

**3.**

> Eight breaking changes, all the same idea: where the compiler used to
> copy or share something silently, you now say which you mean (`mv`,
> `.copy()`, `ref`). Each error names the fix. Plus about 60 correctness
> fixes and a faster aarch64 backend.

**The one code sample:**

```nomen
import System
import System::Stream

func page = (string path, out string) {
    return match path {
        case "/", "/index.html" -> "home\n"
        case _ && path.starts_with("/hello/") -> "hi \{path.substring(7, path.length)}\n"
        case _ -> "not found\n"
    }
}

func handle = (mv HttpConnection conn) {
    while conn.keep_alive() {
        const req = conn.read_request() !! return
        var _ = conn.respond(200, "text/plain", page(req.path))
    }
}

pub func main = () {
    var server = HttpServer.listen_tls(8443, 128, "fullchain.pem", "privkey.pem")
    async {
        while true {
            var conn = server.accept()
            if !conn.is_open() {
                break
            }
            Fiber(handle(mv conn)).start()
        }
    }
}
```
