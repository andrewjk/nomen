import { describe, expect, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";
import { output_batch } from "./output_batch";
import parse_with_imports from "./parse_with_imports";

const batch = output_batch("http");

// Http (System/Net/Http.nm) reports failures through
// `Result<..., HttpError>` like File/Directory. The run tests use a
// connect-refused port on 127.0.0.1 so they are deterministic and never
// touch the network: get/post fail with `HttpError.connect` and `status`
// stays 0. The loopback tests run a real minimal HTTP server over Tcp and
// exercise the success path (request build, status parse, body split) on
// both backends — Http is ported onto Tcp (ASYNC.md Phase 3), so the
// client parks via the netpoller inside a fiber instead of blocking.

describe("Http Result API", () => {
	test("get/post Result shape parses and checks", () => {
		const input = `
var Http h = Http()
match h.get("http://127.0.0.1:1/") {
	case .ok(body) {
		Console.write(body)
	}
	case .fail(e) {
		match e {
			case .dns -> Console.write("dns ")
			case .socket -> Console.write("socket ")
			case .connect -> Console.write("connect ")
			case _ -> Console.write("other ")
		}
	}
}
match h.post("http://127.0.0.1:1/", "hello=world") {
	case .ok(body) {
		Console.write(body)
	}
	case .fail(e) {
		Console.write("post failed")
	}
}
Console.write("\\{h.status}")
`;
		const parsed = parse_with_imports(input);
		expect(parsed.errors).toEqual([]);
	});

	batch.test(
		"get/post on a refused port yield HttpError.connect and status 0",
		`
var Http h = Http()
match h.get("http://127.0.0.1:1/") {
	case .ok(body) {
		Console.write("body?! ")
	}
	case .fail(e) {
		match e {
			case .connect -> Console.write("connect ")
			case _ -> Console.write("other ")
		}
	}
}
match h.post("http://127.0.0.1:1/", "hello=world") {
	case .ok(body) {
		Console.write("body?!")
	}
	case .fail(e) {
		match e {
			case .connect -> Console.write("connect")
			case _ -> Console.write("other")
		}
	}
}
Console.write(" ")
Console.write("\\{h.status}")
`,
		"http_connect_refused",
		"connect connect 0",
	);

	batch.test(
		"get over loopback Tcp returns the body and status",
		`
import System

func serve_one = (ref Tcp listener) {
	// Phase R tranche 3: Tcp is a mv struct — the listener crosses as a
	// ref region borrow (the fiber mutates it through the address; the
	// join bounds the borrow).
	var Tcp conn = listener.accept() !! return    // parks until the client connects
	if conn.fd < 0 {
		return
	}
	var string req = conn.recv(512)
	if req.length > 0 {
		// The Host header carries the non-default port (RFC 9110 §7.2).
		var reply = "no-port"
		if req.contains("Host: 127.0.0.1:18091\\r\\n") {
			reply = "hello"
		}
		conn.send("HTTP/1.1 200 OK\\r\\nContent-Length: \\{reply.length}\\r\\n\\r\\n" + reply)
	}
	conn.close()
}

pub func main = () {
	var Tcp listener = Tcp.listen(18091, 16)
	if listener.fd < 0 {
		Console.write_line("listen failed")
		return
	}
	async {
		var handler = Coroutine(serve_one(ref listener)).start()
		var Http h = Http()
		var Result<string, HttpError> r = h.get("http://127.0.0.1:18091/hello")
		match r {
			case .ok(body) {
				Console.write_line(body)
			}
			case .fail(e) {
				Console.write_line("error")
			}
		}
		Console.write_line("\\{h.status}")
		handler.wait()
	}
	listener.close()
}
`,
		"http_get_loopback",
		"hello\n200\n",
		{ raw: true, audit: false },
	);

	batch.test(
		"post over loopback Tcp delivers the body",
		`
import System

func serve_post = (ref Tcp listener) {
	var Tcp conn = listener.accept() !! return
	if conn.fd < 0 {
		return
	}
	// Accumulate until the posted body shows up (the body is the last thing
	// the client sends, so its arrival means the request is complete).
	var string req = ""
	var bool done = false
	while !done {
		var string chunk = conn.recv(512)
		if chunk.length == 0 {
			done = true
		} else {
			req = req + chunk
			if req.contains("hello=world") {
				done = true
			}
		}
	}
	var string reply = "nope"
	if req.contains("hello=world") {
		reply = "got-post"
	}
	conn.send("HTTP/1.1 201 Created\\r\\nContent-Length: \\{reply.length}\\r\\n\\r\\n" + reply)
	conn.close()
}

pub func main = () {
	var Tcp listener = Tcp.listen(18092, 16)
	if listener.fd < 0 {
		Console.write_line("listen failed")
		return
	}
	async {
		var handler = Coroutine(serve_post(ref listener)).start()
		var Http h = Http()
		var Result<string, HttpError> r = h.post("http://127.0.0.1:18092/submit", "hello=world")
		match r {
			case .ok(body) {
				Console.write_line(body)
			}
			case .fail(e) {
				Console.write_line("error")
			}
		}
		Console.write_line("\\{h.status}")
		handler.wait()
	}
	listener.close()
}
`,
		"http_post_loopback",
		"got-post\n201\n",
		{ raw: true, audit: false },
	);
	batch.test(
		"set_header sends custom headers and a caller-chosen content type",
		`import System
import System::Net

func serve_echo = (ref Tcp listener) {
	var conn = listener.accept() !! return
	if conn.fd < 0 {
		return
	}
	var req = ""
	var done = false
	while !done {
		const chunk = conn.recv(512)
		if chunk.length == 0 {
			done = true
		} else {
			req = req + chunk
			if req.contains("}") {
				done = true
			}
		}
	}
	var lines = ""
	for line of ["content-type: application/json", "x-api-key: k2", "authorization: bearer t", "x-gone: 1", "application/x-www-form"] {
		if req.to_lowercase().contains(line) {
			lines = lines + line + ";"
		}
	}
	conn.send("HTTP/1.1 200 OK\\r\\nContent-Length: \\{lines.length}\\r\\n\\r\\n" + lines)
	conn.close()
}

pub func main = () {
	var listener = Tcp.listen(18095, 16)
	if listener.fd < 0 {
		Console.write_line("listen failed")
		return
	}
	async {
		var handler = Coroutine(serve_echo(ref listener)).start()
		var h = Http()
		h.set_header("Content-Type", "application/json")
		h.set_header("X-Api-Key", "k1")
		h.set_header("x-api-key", "k2")
		h.set_header("Authorization", "Bearer t\\r\\nX-Evil: 1")
		h.set_header("X-Gone", "1")
		h.remove_header("x-gone")
		match h.post("http://127.0.0.1:18095/v1", "{\\"a\\":1}") {
			case .ok(body) -> Console.write_line(body)
			case .fail(e) -> Console.write_line("error")
		}
		Console.write_line("\\{h.status} \\{h.has_header("content-type")} \\{h.has_header("x-gone")}")
		handler.wait()
	}
	listener.close()
}
`,
		"http_custom_headers",
		"content-type: application/json;x-api-key: k2;authorization: bearer t;\n200 true false\n",
		{ raw: true },
	);
	batch.test(
		"default_content_type = false sends a body without a Content-Type",
		`import System
import System::Net

func serve_echo = (ref Tcp listener) {
	var conn = listener.accept() !! return
	if conn.fd < 0 {
		return
	}
	var req = ""
	var done = false
	while !done {
		const chunk = conn.recv(512)
		if chunk.length == 0 {
			done = true
		} else {
			req = req + chunk
			if req.contains("payload") {
				done = true
			}
		}
	}
	const has_type = req.to_lowercase().contains("content-type")
	const reply = "type=\\{has_type}"
	conn.send("HTTP/1.1 200 OK\\r\\nContent-Length: \\{reply.length}\\r\\n\\r\\n" + reply)
	conn.close()
}

pub func main = () {
	var listener = Tcp.listen(18098, 16)
	if listener.fd < 0 {
		Console.write_line("listen failed")
		return
	}
	async {
		var handler = Coroutine(serve_echo(ref listener)).start()
		var h = Http()
		h.default_content_type = false
		match h.post("http://127.0.0.1:18098/raw", "payload") {
			case .ok(body) -> Console.write_line(body)
			case .fail(e) -> Console.write_line("error")
		}
		handler.wait()
	}
	listener.close()
}
`,
		"http_no_content_type",
		"type=false\n",
		{ raw: true },
	);

	batch.test(
		"put, patch, delete and send; response headers; chunked bodies",
		`import System
import System::Net

func serve = (ref Tcp listener, int count) {
	var n = 0
	while n < count; n += 1 {
		var conn = listener.accept() !! return
		if conn.fd < 0 {
			return
		}
		var req = ""
		var done = false
		while !done {
			const chunk = conn.recv(512)
			if chunk.length == 0 {
				done = true
			} else {
				req = req + chunk
				const head_end = req.index_of("\\r\\n\\r\\n")
				if head_end >= 0 {
					const lower = req.to_lowercase()
					const at = lower.index_of("content-length: ")
					if at < 0 {
						done = true
					} else {
						const cl_end = lower.index_of_from("\\r", at)
						const want = int.parse(lower.substring(at + 16, cl_end))
						if req.length >= head_end + 4 + want {
							done = true
						}
					}
				}
			}
		}
		const line = req.substring(0, req.index_of("\\r\\n"))
		const body = req.substring(req.index_of("\\r\\n\\r\\n") + 4, req.length)
		const a = line + "|"
		const b = body + "!"
		conn.send("HTTP/1.1 200 OK\\r\\nX-Served-By: loop\\r\\nTransfer-Encoding: chunked\\r\\n\\r\\n")
		conn.send("\\{a.length:x}\\r\\n\\{a}\\r\\n\\{b.length:x};ext=1\\r\\n\\{b}\\r\\n0\\r\\n\\r\\n")
		conn.close()
	}
}

func listed = (ref Http h, out string) {
	var sb = StringBuilder()
	for header of h.response_header_list() {
		sb.append("[\\{header.name}=\\{header.value}]")
	}
	return sb.to_string()
}

func show = (ref Http h, Result<string, HttpError> r) {
	match r {
		case .ok(body) -> Console.write_line("\\{h.status} \\{body} \\{h.response_header("x-served-by") ?? "-"} \\{h.response_header("missing") ?? "-"} \\{listed(ref h)}")
		case .fail(e) -> Console.write_line("error")
	}
}

pub func main = () {
	var listener = Tcp.listen(18096, 16)
	if listener.fd < 0 {
		Console.write_line("listen failed")
		return
	}
	async {
		const handler = Coroutine(serve(ref listener, 4)).start()
		var h = Http()
		h.set_header("Content-Type", "application/json")
		show(ref h, h.put("http://127.0.0.1:18096/items/1", "{\\"a\\":1}"))
		show(ref h, h.patch("http://127.0.0.1:18096/items/1", "{}"))
		show(ref h, h.delete("http://127.0.0.1:18096/items/1"))
		show(ref h, h.send("OPTIONS", "http://127.0.0.1:18096/", ""))
		handler.wait()
	}
	listener.close()
}
`,
		"http_methods_chunked",
		'200 PUT /items/1 HTTP/1.1|{"a":1}! loop - [X-Served-By=loop][Transfer-Encoding=chunked]\n' +
			"200 PATCH /items/1 HTTP/1.1|{}! loop - [X-Served-By=loop][Transfer-Encoding=chunked]\n" +
			"200 DELETE /items/1 HTTP/1.1|! loop - [X-Served-By=loop][Transfer-Encoding=chunked]\n" +
			"200 OPTIONS / HTTP/1.1|! loop - [X-Served-By=loop][Transfer-Encoding=chunked]\n",
		{ raw: true, audit: true },
	);
});

// https:// runs over Tls (System/Net/Tls.nm) — the platform's TLS:
// Network.framework on macOS, OpenSSL (loaded at run time) elsewhere. These
// stay off the network: a refused loopback port fails with `connect`, and a
// loopback server that answers in plain text fails the handshake with `tls`
// (it holds the connection open, so the client sees its reply rather than a
// reset). A real fetch from a public server runs only when
// NOMEN_NETWORK_TESTS is set.
describe("Https", () => {
	batch.test(
		"https on a refused port, and a plain-text server, fail with connect and tls",
		`
import System

func serve_plain = (ref Tcp listener) {
	var conn = listener.accept() !! return
	if conn.fd < 0 {
		return
	}
	const hello = conn.recv(512)
	if hello.length > 0 {
		conn.send("HTTP/1.1 400 Bad Request\\r\\nContent-Length: 0\\r\\n\\r\\n")
	}
	var more = conn.recv(512)
	while more.length > 0 {
		more = conn.recv(512)
	}
	conn.close()
}

func outcome = (Result<string, HttpError> r, out string) {
	var text = "body"
	match r {
		case .ok(body) {}
		case .fail(e) {
			text = "other"
			match e {
				case .connect -> text = "connect"
				case .tls -> text = "tls"
				case _ {}
			}
		}
	}
	return text
}

pub func main = () {
	var refused = Http()
	Console.write_line("\\{outcome(refused.get("https://127.0.0.1:1/"))} \\{refused.status}")
	var listener = Tcp.listen(18094, 16)
	if listener.fd < 0 {
		Console.write_line("listen failed")
		return
	}
	async {
		var handler = Coroutine(serve_plain(ref listener)).start()
		var h = Http()
		Console.write_line("\\{outcome(h.get("https://127.0.0.1:18094/"))} \\{h.status}")
		handler.wait()
	}
	listener.close()
}
`,
		"https_loopback_failures",
		"connect 0\ntls 0\n",
		{ raw: true },
	);

	batch.test(
		"timeouts: a silent server fails Tcp recv, Http and Https with timeout",
		`import System
import System::Net

// Accept \`count\` connections and hold each open, silent, until the client
// gives up and closes it.
func hold = (ref Tcp listener, int count) {
	var n = 0
	while n < count; n += 1 {
		var conn = listener.accept() !! return
		if conn.fd < 0 {
			return
		}
		var more = conn.recv(512)
		while more.length > 0 {
			more = conn.recv(512)
		}
		conn.close()
	}
}

func outcome = (Result<string, HttpError> r, out string) {
	var text = "body"
	match r {
		case .ok(body) {}
		case .fail(e) {
			text = "other"
			match e {
				case .timeout -> text = "timeout"
				case _ {}
			}
		}
	}
	return text
}

pub func main = () {
	var listener = Tcp.listen(18097, 16)
	if listener.fd < 0 {
		Console.write_line("listen failed")
		return
	}
	async {
		const handler = Coroutine(hold(ref listener, 3)).start()
		var c = Tcp.connect("127.0.0.1", 18097, 2000)
		c.timeout_ms = 200
		const got = c.recv(64)
		Console.write_line("tcp [\\{got}] \\{c.last_error}")
		c.close()
		var h = Http()
		h.timeout_ms = 200
		Console.write_line("http \\{outcome(h.get("http://127.0.0.1:18097/"))} \\{h.status}")
		Console.write_line("https \\{outcome(h.get("https://127.0.0.1:18097/"))} \\{h.status}")
		handler.wait()
	}
	listener.close()
}
`,
		"http_timeouts",
		"tcp [] 8\nhttp timeout 0\nhttps timeout 0\n",
		{ raw: true },
	);

	batch.test(
		"what a URL's parts become in a request",
		`import System
import System::Net

// Answer \`count\` requests with the request line, Host and Authorization they had.
func echo = (ref Tcp listener, int count) {
	for _ of 0..count {
		var conn = listener.accept() !! return
		if conn.fd < 0 {
			return
		}
		var text = ""
		while !text.contains("\\r\\n\\r\\n") {
			const more = conn.recv(512)
			if more.length == 0 {
				break
			}
			text = text + more
		}
		var reply = ""
		for line of text.split("\\r\\n") {
			if line.starts_with("GET") || line.starts_with("Host") || line.starts_with("Auth") {
				reply = reply + line.to_string() + ";"
			}
		}
		conn.send("HTTP/1.1 200 OK\\r\\nContent-Length: \\{reply.length}\\r\\n\\r\\n" + reply)
		conn.close()
	}
}

pub func main = () {
	var listener = Tcp.listen(18191, 16)
	if listener.fd < 0 {
		Console.write_line("listen failed")
		return
	}
	async {
		const handler = Coroutine(echo(ref listener, 5)).start()
		for url of ["http://127.0.0.1:18191?q=1", "127.0.0.1:18191/a b#part", "HTTP://127.0.0.1:18191/x/?next=http://h/#y", "http://ann:s%20t@127.0.0.1:18191/"] {
			var h = Http()
			Console.write_line(h.get(url) !! "failed")
		}
		var own = Http()
		own.set_header("Authorization", "Bearer t")
		Console.write_line(own.get("http://ann:pw@127.0.0.1:18191/") !! "failed")
		handler.wait()
	}
	listener.close()
	for bad of ["", "http://", "http://h:99999/", "http://a<b/"] {
		var h = Http()
		match h.get(bad) {
			case .ok(_) -> Console.write("sent?! ")
			case .fail(e) {
				match e {
					case .other -> Console.write("other ")
					case _ -> Console.write("wrong error ")
				}
			}
		}
	}
}
`,
		"http_url_parts",
		`GET /?q=1 HTTP/1.1;Host: 127.0.0.1:18191;
GET /a%20b HTTP/1.1;Host: 127.0.0.1:18191;
GET /x/?next=http://h/ HTTP/1.1;Host: 127.0.0.1:18191;
GET / HTTP/1.1;Host: 127.0.0.1:18191;Authorization: Basic YW5uOnMgdA==;
GET / HTTP/1.1;Host: 127.0.0.1:18191;Authorization: Bearer t;
other other other other `,
		{ raw: true },
	);

	test.skipIf(!process.env.NOMEN_NETWORK_TESTS)(
		"https fetches a public page, and refuses an expired certificate",
		async () => {
			const input = `
import System

pub func main = () {
	var h = Http()
	match h.get("https://example.com/") {
		case .ok(body) -> Console.write_line("\\{h.status} \\{body.contains("Example Domain")}")
		case .fail(e) -> Console.write_line("failed")
	}
	match h.get("https://expired.badssl.com/") {
		case .ok(body) -> Console.write_line("accepted?!")
		case .fail(e) -> Console.write_line("refused")
	}
}
`;
			await build_and_check_output(input, "https_network", "200 true\nrefused\n", true, {
				audit: true,
			});
		},
	);
});
