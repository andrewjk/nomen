# HttpHeader

## `mv struct HttpHeader`

One header of an HTTP response — `Http.response_header_list` gives them all

    for header of http.response_header_list() {
    	if header.name.to_lowercase().starts_with("x-amz-meta-") {
    		Console.write_line("\{header.name}: \{header.value}")
    	}
    }

**Members:**

- `mv string name` — The header's name as the server sent it (compare names without regard to case).
- `mv string value` — The header's value, with surrounding spaces trimmed.
