# Url

## `mv struct Url: Stringable`

A URL taken apart (RFC 3986): change a part, and `to_string` puts it back together.

```
var url = Url.parse_or_null("https://example.com:8080/a/b?q=tea#top") ?? Url()
Console.write_line("\{url.host} \{url.port ?? 443} \{url.path}")   // example.com 8080 /a/b
const q = url.query_value("q") ?? ""                            // tea
const next = url.resolve_or_null("../c") ?? Url()               // https://example.com:8080/c

var params = QueryParams()
params.add("q", "tea & cake")
url.query = params.to_string()                                  // q=tea+%26+cake
```

The parts are kept as they are written in a URL, with `%20` for a space. `Url.encode`
makes any text safe to put in one, and `Url.decode_or_null` reads it back.

**Members:**

- `mv scheme = ""` — What comes before the first `:`, in lower case: `https`. "" for a relative URL.
- `mv user_info = ""` — The name, and maybe a password, before an `@`: `ann:secret`. "" for none.
- `mv host = ""` — The host, in lower case: a name, or an address, an IPv6 one in its brackets. "" for none.
- `var int? port = null` — The port, or null when the URL doesn't give one (see `port_or_default`).
- `mv path = ""` — The path, with its first `/`: `/a/b`. "" for none.
- `mv query = ""` — What comes after the `?`, without it (see `QueryParams`). "" for none.
- `mv fragment = ""` — What comes after the `#`, without it. "" for none.
- `func #init = (ref self)` — An empty URL, to fill in.
- `func parse_or_null = (string text, out Url?)` — Take `text` apart, or null when it isn't a URL. A relative one, such as `/a?b=c`, is read too, with no scheme or host. Spaces, control characters and `\` are never accepted; write them with `Url.encode`.
- `func to_string = (self, mv out string)` — The URL as text.
- `func port_or_default = (self, out int?)` — The port, or the usual one for the scheme: 80 for `http` and `ws`, 443 for `https` and `wss`. Null when there is neither.
- `func resolve_or_null = (self, string link, out Url?)` — Where `link` goes from here, as a browser works it out: `../c`, `?page=2`, `/top` and `//other.com/x` all start from this URL, and a full URL replaces it. Null when `link` isn't a URL.
- `func query_value = (self, string name, out string?)` — The value of the first query parameter called `name`, decoded, or null when there is none. Use `QueryParams.parse(url.query)` to read more than one.
- `func encode = (string text, mv out string)` — `text` made safe to put in any part of a URL: everything but letters, digits, `-`, `.`, `_` and `~` becomes `%` and two hex digits for each byte.
- `func decode_or_null = (string text, out string?)` — `text` with each `%` and its two hex digits read back, or null when a `%` has no two hex digits after it.
