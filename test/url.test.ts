import { describe } from "vite-plus/test";

import { output_batch } from "./output_batch";

const batch = output_batch("url");

describe("Url", () => {
	batch.test(
		"takes URLs apart, and refuses what is not one",
		`import System
import System::Net

func show = (string text) {
	const url = Url.parse_or_null(text)
	if url == null {
		Console.write_line("null <- \\{text}")
		return
	}
	Console.write_line("[\\{url.scheme}] [\\{url.user_info}] [\\{url.host}] [\\{url.port ?? -1}] [\\{url.path}] [\\{url.query}] [\\{url.fragment}] \\{url.to_string() == text} \\{url.port_or_default() ?? -1}")
}

pub func main = () {
	for text of ["https://ann:pw@example.com:8080/a/b?q=1&r=/x?#top", "HTTP://EXAMPLE.com", "http://h?x=1", "http://h#f", "/a/b?c", "?q", "#f", "", "mailto:ann@example.com", "file:///etc/hosts", "http://[::1]:80/x", "http://[2001:db8::1]", "a/b:c", "http://h:/x"] {
		show(text)
	}
	for text of ["http://a b/", "http://h:99999/", "http://h:8x/", "http://[::1/", "http://a@b@c/", "http://:80/", "1a:b", "http://a\\\\b/", ":x", "http://h\\n/", "http://[::1]x/", "http://a<b/"] {
		show(text)
	}
}
`,
		"url_parts",
		`[https] [ann:pw] [example.com] [8080] [/a/b] [q=1&r=/x?] [top] true 8080
[http] [] [example.com] [-1] [] [] [] false 80
[http] [] [h] [-1] [] [x=1] [] true 80
[http] [] [h] [-1] [] [] [f] true 80
[] [] [] [-1] [/a/b] [c] [] true -1
[] [] [] [-1] [] [q] [] true -1
[] [] [] [-1] [] [] [f] true -1
[] [] [] [-1] [] [] [] true -1
[mailto] [] [] [-1] [ann@example.com] [] [] true -1
[file] [] [] [-1] [/etc/hosts] [] [] true -1
[http] [] [[::1]] [80] [/x] [] [] true 80
[http] [] [[2001:db8::1]] [-1] [] [] [] true 80
[] [] [] [-1] [a/b:c] [] [] true -1
[http] [] [h] [-1] [/x] [] [] false 80
null <- http://a b/
null <- http://h:99999/
null <- http://h:8x/
null <- http://[::1/
null <- http://a@b@c/
null <- http://:80/
null <- 1a:b
null <- http://a\\b/
null <- :x
null <- http://h
/
null <- http://[::1]x/
null <- http://a<b/
`,
		{ raw: true, js: true },
	);

	batch.test(
		"follows links (RFC 3986 section 5.4)",
		`import System
import System::Net

func link = (string base, string to, string want) {
	const from = Url.parse_or_null(base) ?? Url()
	const got = from.resolve_or_null(to)?.to_string() ?? "null"
	if got != want {
		Console.write_line("WRONG \\{to}: \\{got}, not \\{want}")
	}
}

pub func main = () {
	const base = "http://a/b/c/d;p?q"
	link(base, "g:h", "g:h")
	link(base, "g", "http://a/b/c/g")
	link(base, "./g", "http://a/b/c/g")
	link(base, "g/", "http://a/b/c/g/")
	link(base, "/g", "http://a/g")
	link(base, "//g", "http://g")
	link(base, "?y", "http://a/b/c/d;p?y")
	link(base, "g?y", "http://a/b/c/g?y")
	link(base, "#s", "http://a/b/c/d;p?q#s")
	link(base, "g#s", "http://a/b/c/g#s")
	link(base, "g?y#s", "http://a/b/c/g?y#s")
	link(base, ";x", "http://a/b/c/;x")
	link(base, "g;x?y#s", "http://a/b/c/g;x?y#s")
	link(base, "", "http://a/b/c/d;p?q")
	link(base, ".", "http://a/b/c/")
	link(base, "./", "http://a/b/c/")
	link(base, "..", "http://a/b/")
	link(base, "../", "http://a/b/")
	link(base, "../g", "http://a/b/g")
	link(base, "../..", "http://a/")
	link(base, "../../", "http://a/")
	link(base, "../../g", "http://a/g")
	link(base, "../../../g", "http://a/g")
	link(base, "../../../../g", "http://a/g")
	link(base, "/./g", "http://a/g")
	link(base, "/../g", "http://a/g")
	link(base, "g.", "http://a/b/c/g.")
	link(base, "..g", "http://a/b/c/..g")
	link(base, "./../g", "http://a/b/g")
	link(base, "./g/.", "http://a/b/c/g/")
	link(base, "g/./h", "http://a/b/c/g/h")
	link(base, "g/../h", "http://a/b/c/h")
	link(base, "g;x=1/../y", "http://a/b/c/y")
	link(base, "g?y/../x", "http://a/b/c/g?y/../x")
	link(base, "g#s/../x", "http://a/b/c/g#s/../x")
	link(base, "http:g", "http:g")
	link("http://a", "g", "http://a/g")
	link("http://a:1/x", "b c", "null")
	link("http://a/x", "/..//b", "http://a//b")
	Console.write_line("done")
}
`,
		"url_links",
		`done
`,
		{ raw: true, js: true },
	);

	batch.test(
		"a path that would read as a host or scheme is written safely",
		`import System
import System::Net

pub func main = () {
	var odd = Url()
	odd.path = "//evil.com/x"
	Console.write("\\{odd} ")
	odd.path = "a:b"
	Console.write("\\{odd} ")
	odd.host = "h"
	Console.write_line("\\{odd}")
}
`,
		"url_odd_paths",
		`/.//evil.com/x ./a:b //h/a:b
`,
		{ raw: true, js: true },
	);

	batch.test(
		"percent-encoding and query parameters",
		`import System
import System::Net

pub func main = () {
	const text = "tea & cäke 🍰/~a+b%"
	const safe = Url.encode(text)
	Console.write_line("\\{safe} \\{(Url.decode_or_null(safe) ?? "") == text} \\{Url.decode_or_null("a%2") == null} \\{Url.decode_or_null("a+%20b") ?? "-"}|")
	var params = QueryParams.parse("a=1&b=x+y%26z&a=2&&flag&=e&bad=%zz&c=d=e")
	Console.write_line("\\{params.length} \\{params} \\{params.get_or_null("b") ?? "-"} \\{params.get_all("a").length} \\{params.has("flag")} \\{params.get_or_null("no") ?? "-"}")
	params.set("a", "ü 3")
	params.remove("bad")
	Console.write_line("\\{params} \\{params.get_or_null("a") ?? "-"}")
	Console.write_line("\\{(Url.parse_or_null("http://h/?q=a%20b") ?? Url()).query_value("q") ?? "-"}")
}
`,
		"url_query",
		`tea%20%26%20c%C3%A4ke%20%F0%9F%8D%B0%2F~a%2Bb%25 true true a+ b|
7 a=1&b=x+y%26z&a=2&flag=&=e&bad=%25zz&c=d%3De x y&z 2 true -
b=x+y%26z&flag=&=e&c=d%3De&a=%C3%BC+3 ü 3
a b
`,
		{ raw: true, js: true },
	);
});
