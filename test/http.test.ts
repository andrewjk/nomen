import { describe, expect, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";
import parse_with_imports from "./parse_with_imports";

// Http (System/Stream/Http.nm) reports failures through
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

	test("get/post on a refused port yield HttpError.connect and status 0", async () => {
		const input = `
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
`;
		await build_and_check_output(input, "http_connect_refused", "connect connect 0");
	});

	test("get over loopback Tcp returns the body and status", async () => {
		const input = `
import System

func serve_one = (ref Tcp listener) {
	// Phase R tranche 3: Tcp is a mv struct — the listener crosses as a
	// ref region borrow (the fiber mutates it through the address; the
	// join bounds the borrow).
	var Tcp conn = listener.accept()    // parks until the client connects
	if conn.fd < 0 {
		return
	}
	var string req = conn.recv(512)
	if req.length > 0 {
		conn.send("HTTP/1.1 200 OK\\r\\nContent-Length: 5\\r\\n\\r\\nhello")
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
		var handler = Fiber(serve_one(ref listener)).start()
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
`;
		await build_and_check_output(input, "http_get_loopback", "hello\n200\n", true, {
			audit: false,
		});
	});

	test("post over loopback Tcp delivers the body", async () => {
		const input = `
import System

func serve_post = (ref Tcp listener) {
	var Tcp conn = listener.accept()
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
		var handler = Fiber(serve_post(ref listener)).start()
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
`;
		await build_and_check_output(input, "http_post_loopback", "got-post\n201\n", true, {
			audit: false,
		});
	});
	test("set_header sends custom headers and a caller-chosen content type", async () => {
		const input = `import System
import System::Stream

func serve_echo = (ref Tcp listener) {
	var conn = listener.accept()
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
		var handler = Fiber(serve_echo(ref listener)).start()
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
`;
		await build_and_check_output(
			input,
			"http_custom_headers",
			"content-type: application/json;x-api-key: k2;authorization: bearer t;\n200 true false\n",
			true,
			{ audit: true },
		);
	});
});

// https:// runs over Tls (System/Stream/Tls.nm) — the platform's TLS:
// Network.framework on macOS, OpenSSL (loaded at run time) elsewhere. These
// stay off the network: a refused loopback port fails with `connect`, and a
// loopback server that answers in plain text fails the handshake with `tls`
// (it holds the connection open, so the client sees its reply rather than a
// reset). A real fetch from a public server runs only when
// NOMEN_NETWORK_TESTS is set.
describe("Https", () => {
	test("https on a refused port, and a plain-text server, fail with connect and tls", async () => {
		const input = `
import System

func serve_plain = (ref Tcp listener) {
	var conn = listener.accept()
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
		var handler = Fiber(serve_plain(ref listener)).start()
		var h = Http()
		Console.write_line("\\{outcome(h.get("https://127.0.0.1:18094/"))} \\{h.status}")
		handler.wait()
	}
	listener.close()
}
`;
		await build_and_check_output(input, "https_loopback_failures", "connect 0\ntls 0\n", true, {
			audit: true,
		});
	});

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
