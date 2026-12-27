# QueryParams

## `mv struct QueryParams: Stringable`

The names and values in a URL's query or a web form, in order. A name can be there more
than once.

```
var params = QueryParams()
params.add("q", "tea & cake")
params.add("page", "2")
const text = params.to_string()                     // q=tea+%26+cake&page=2
const page = QueryParams.parse(text).get_or_null("page") ?? "1"
```

**Members:**

- `readonly int length: length >= 0 = 0` — How many there are, counting each repeat of a name.
- `func #init = (ref self)` — No parameters yet.
- `func parse = (string text, out QueryParams)` — Read `text`, such as `q=tea&page=2`. A `+` is a space, and a name without `=` has the value "". Anything can be read, so a `%` that isn't followed by two hex digits is kept.
- `func add = (ref self { names, values }, string name, string value)` — Add `name` with `value` at the end, after any of the same name.
- `func set = (ref self { names, values }, string name, string value)` — Make `value` the only one for `name`.
- `func remove = (ref self { names, values }, string name)` — Take out every `name`.
- `func has = (self, string name, out bool)` — Whether `name` is there.
- `func get_or_null = (self, string name, out string?)` — The first value of `name`, or null when it isn't there.
- `func get_all = (self, string name, out List<string>)` — Every value of `name`, in order.
- `func to_string = (self, mv out string)` — It as text to put after the `?` of a URL, or to send as a form.
