import path from "node:path";

import { describe, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";

// HttpServer / HttpConnection / HttpRequest (core/System/Stream): each test
// serves one request on a loopback port from a coroutine while `main` plays the
// client over a plain Tcp socket, and checks both sides — what the server
// parsed and what the client got back.

// A coroutine that accepts one connection, reads the request and prints what it
// parsed, then responds with `respond_body`'s statement.
function server_program(port: number, request: string, respond: string, timeout_ms = 0): string {
	return `
import System
import System::Stream

func serve_one = (ref HttpServer server {}) {
	var conn = server.accept() !! return
	${timeout_ms ? `conn.timeout_ms = ${timeout_ms}` : ""}
	match conn.read_request() {
		case .ok(req) {
			Console.write_line("\\{req.method}|\\{req.path}|\\{req.query}|\\{req.version}|\\{req.body}")
			Console.write_line("host=\\{req.header("HOST") ?? "none"} missing=\\{req.header("x-nope") ?? "none"}")
			${respond}
		}
		case .fail(e) {
			const name = match e {
				case .closed -> "closed"
				case .malformed -> "malformed"
				case .too_large -> "too_large"
				case .timed_out -> "timed_out"
				case .cancelled -> "cancelled"
			}
			Console.write_line("fail \\{name}")
			var _ = conn.respond_status(400)
		}
	}
}

pub func main = () {
	var server = HttpServer.listen(${port}, 16)
	if !server.is_open() {
		Console.write_line("listen failed")
		return
	}
	async {
		const handler = Coroutine(serve_one(ref server)).start()
		var c = Tcp.connect("127.0.0.1", ${port})
		var _ = c.send("${request}")
		const reply = c.recv_all()
		Console.write_line(reply.replace_all("\\r\\n", "|"))
		handler.wait()
	}
}
`;
}

describe("HttpServer", () => {
	test("reads the request line, query, headers and body", async () => {
		const input = server_program(
			18121,
			"POST /items?sort=name HTTP/1.1\\r\\nHost: example.test\\r\\nContent-Length: 5\\r\\n\\r\\nhello",
			`var _ = conn.respond(201, "text/plain", "made")`,
		);
		await build_and_check_output(
			input,
			"http_server_request",
			"POST|/items|sort=name|HTTP/1.1|hello\n" +
				"host=example.test missing=none\n" +
				"HTTP/1.1 201 Created|Content-Type: text/plain|Content-Length: 4|Connection: keep-alive||made\n",
			true,
			{ audit: true },
		);
	});

	test("a request with no query or body, answered with respond_status", async () => {
		const input = server_program(
			18122,
			"GET /missing HTTP/1.1\\r\\nhost:  spaced  \\r\\n\\r\\n",
			`var _ = conn.respond_status(404)`,
		);
		await build_and_check_output(
			input,
			"http_server_status",
			"GET|/missing||HTTP/1.1|\n" +
				"host=spaced missing=none\n" +
				"HTTP/1.1 404 Not Found|Content-Type: text/plain; charset=utf-8|Content-Length: 10|Connection: keep-alive||Not Found\n",
			true,
			{ audit: true },
		);
	});

	test("a malformed request line fails with .malformed", async () => {
		const input = server_program(18123, "NONSENSE\\r\\n\\r\\n", `var _ = conn.respond_status(200)`);
		await build_and_check_output(
			input,
			"http_server_malformed",
			"fail malformed\n" +
				"HTTP/1.1 400 Bad Request|Content-Type: text/plain; charset=utf-8|Content-Length: 12|Connection: close||Bad Request\n",
			true,
			{ audit: true },
		);
	});

	test("a client that stalls mid-request fails with .timed_out", async () => {
		// The head never ends; the client keeps the socket open until the
		// server gives up and answers.
		const input = server_program(
			18125,
			"GET /slow HTTP/1.1\\r\\nHost: x\\r\\n",
			`var _ = conn.respond_status(200)`,
			200,
		);
		await build_and_check_output(
			input,
			"http_server_timeout",
			"fail timed_out\n" +
				"HTTP/1.1 400 Bad Request|Content-Type: text/plain; charset=utf-8|Content-Length: 12|Connection: close||Bad Request\n",
			true,
			{ audit: true },
		);
	});

	// One connection, served for as long as the client keeps it alive: each
	// request is printed as the server parsed it, then the client prints the
	// whole conversation it got back.
	function keep_alive_program(port: number, sends: string[]): string {
		return `
import System
import System::Stream

func serve = (ref HttpServer server {}) {
	var conn = server.accept() !! return
	conn.timeout_ms = 2000
	while conn.keep_alive() {
		match conn.read_request() {
			case .ok(req) {
				Console.write_line("\\{req.method} \\{req.path} \\{req.version} [\\{req.body}]")
				var _ = conn.respond(200, "text/plain", "got \\{req.path}")
			}
			case .fail(e) {
				const name = match e {
					case .closed -> "closed"
					case .malformed -> "malformed"
					case .too_large -> "too_large"
					case .timed_out -> "timed_out"
					case .cancelled -> "cancelled"
				}
				Console.write_line("fail \\{name}")
				if name != "closed" {
					var _ = conn.respond_status(400)
				}
			}
		}
	}
	Console.write_line("done")
}

pub func main = () {
	var server = HttpServer.listen(${port}, 16)
	async {
		const handler = Coroutine(serve(ref server)).start()
		var c = Tcp.connect("127.0.0.1", ${port})
${sends.map((x) => `\t\tvar _ = c.send("${x}")`).join("\n")}
		const reply = c.recv_all()
		Console.write_line(reply.replace_all("\\r\\n", "|"))
		handler.wait()
	}
}
`;
	}

	function ok(path: string, connection = "keep-alive"): string {
		const body = `got ${path}`;
		return `HTTP/1.1 200 OK|Content-Type: text/plain|Content-Length: ${body.length}|Connection: ${connection}||${body}`;
	}

	test("keep-alive serves pipelined requests and a chunked body until Connection: close", async () => {
		const input = keep_alive_program(18126, [
			"GET /a HTTP/1.1\\r\\nHost: x\\r\\n\\r\\nPOST /b HTTP/1.1\\r\\nContent-Length: 3\\r\\n\\r\\nabc",
			"POST /c HTTP/1.1\\r\\nTransfer-Encoding: chunked\\r\\n\\r\\n4;ext=1\\r\\nWiki\\r\\n",
			"5\\r\\npedia\\r\\n0\\r\\nX-Trailer: 1\\r\\n\\r\\n",
			"GET /d HTTP/1.1\\r\\nConnection: close\\r\\n\\r\\n",
		]);
		await build_and_check_output(
			input,
			"http_server_keep_alive",
			"GET /a HTTP/1.1 []\n" +
				"POST /b HTTP/1.1 [abc]\n" +
				"POST /c HTTP/1.1 [Wikipedia]\n" +
				"GET /d HTTP/1.1 []\n" +
				"done\n" +
				ok("/a") +
				ok("/b") +
				ok("/c") +
				ok("/d", "close") +
				"\n",
			true,
			{ audit: true },
		);
	});

	test("HTTP/1.0 closes unless it asks for keep-alive; the client closing ends the loop", async () => {
		const input = keep_alive_program(18127, [
			"GET /a HTTP/1.0\\r\\nConnection: Keep-Alive\\r\\n\\r\\nGET /b HTTP/1.0\\r\\n\\r\\n",
		]);
		await build_and_check_output(
			input,
			"http_server_http10",
			"GET /a HTTP/1.0 []\n" +
				"GET /b HTTP/1.0 []\n" +
				"done\n" +
				ok("/a") +
				ok("/b", "close") +
				"\n",
			true,
			{ audit: true },
		);
	});

	test("Content-Length with Transfer-Encoding, or a bad chunk size, is .malformed", async () => {
		const input = keep_alive_program(18128, [
			"POST /a HTTP/1.1\\r\\nContent-Length: 3\\r\\nTransfer-Encoding: chunked\\r\\n\\r\\n0\\r\\n\\r\\n",
		]);
		const bad_request =
			"HTTP/1.1 400 Bad Request|Content-Type: text/plain; charset=utf-8|Content-Length: 12|Connection: close||Bad Request\n";
		await build_and_check_output(
			input,
			"http_server_smuggle",
			"fail malformed\ndone\n" + bad_request,
			true,
			{ audit: true },
		);
		const chunk = keep_alive_program(18129, [
			"POST /a HTTP/1.1\\r\\nTransfer-Encoding: chunked\\r\\n\\r\\nzz\\r\\nhi\\r\\n0\\r\\n\\r\\n",
		]);
		await build_and_check_output(
			chunk,
			"http_server_bad_chunk",
			"fail malformed\ndone\n" + bad_request,
			true,
			{ audit: true },
		);
	});

	test("Expect: 100-continue gets a 100 Continue before the body is read", async () => {
		// The client sends the head, waits for the interim response, and only
		// then the body.
		const input = `
import System
import System::Stream

func serve = (ref HttpServer server {}) {
	var conn = server.accept() !! return
	match conn.read_request() {
		case .ok(req) {
			Console.write_line("body [\\{req.body}]")
			var _ = conn.respond(200, "text/plain", "thanks")
		}
		case .fail(e) -> Console.write_line("fail")
	}
}

pub func main = () {
	var server = HttpServer.listen(18130, 16)
	async {
		const handler = Coroutine(serve(ref server)).start()
		var c = Tcp.connect("127.0.0.1", 18130)
		var _ = c.send("PUT /up HTTP/1.1\\r\\nContent-Length: 5\\r\\nExpect: 100-continue\\r\\n\\r\\n")
		const interim = c.recv(64)
		Console.write_line(interim.replace_all("\\r\\n", "|"))
		var _ = c.send("hello")
		handler.wait()
	}
}
`;
		await build_and_check_output(
			input,
			"http_server_continue",
			"HTTP/1.1 100 Continue||\nbody [hello]\n",
			true,
			{ audit: true },
		);
	});

	test("serve_file serves a file, refuses .. and 404s a missing one", async () => {
		// The binary runs from its build folder, so the fixture root is absolute.
		const root = path.resolve("test/fixtures/http_server");
		const input = `
import System
import System::Stream

func serve_one = (ref HttpServer server {}, string path) {
	var conn = server.accept() !! return
	match conn.read_request() {
		case .ok(req) {
			const status = conn.serve_file("${root}", req.path)
			Console.write_line("\\{path} -> \\{status}")
		}
		case .fail(e) -> Console.write_line("fail")
	}
}

func fetch = (ref HttpServer server {}, string path) {
	async {
		const handler = Coroutine(serve_one(ref server, path)).start()
		var c = Tcp.connect("127.0.0.1", 18124)
		var _ = c.send("GET \\{path} HTTP/1.1\\r\\n\\r\\n")
		const reply = c.recv_all()
		const head_end = reply.index_of("\\r\\n\\r\\n")
		const type_at = reply.index_of("Content-Type: ")
		const type_end = reply.index_of_from("\\r\\n", type_at)
		Console.write_line(reply.substring(type_at, type_end))
		Console.write_line(reply.substring(head_end + 4, reply.length).trim())
		handler.wait()
	}
}

pub func main = () {
	var server = HttpServer.listen(18124, 16)
	fetch(ref server, "/")
	fetch(ref server, "/../secret")
	fetch(ref server, "/nope.css")
}
`;
		await build_and_check_output(
			input,
			"http_server_serve_file",
			"/ -> 200\n" +
				"Content-Type: text/html; charset=utf-8\n" +
				"<p>hello</p>\n" +
				"/../secret -> 403\n" +
				"Content-Type: text/plain; charset=utf-8\n" +
				"Forbidden\n" +
				"/nope.css -> 404\n" +
				"Content-Type: text/plain; charset=utf-8\n" +
				"Not Found\n",
			true,
			{ audit: true },
		);
	});

	test("reason_phrase and mime_type", async () => {
		const input = `
import System
import System::Stream

pub func main = () {
	Console.write_line("\\{HttpServer.reason_phrase(200)}|\\{HttpServer.reason_phrase(418)}|\\{HttpServer.reason_phrase(503)}")
	Console.write_line(HttpServer.mime_type("/a/B.PNG"))
	Console.write_line(HttpServer.mime_type("site.css"))
	Console.write_line(HttpServer.mime_type("data.bin"))
}
`;
		await build_and_check_output(
			input,
			"http_server_lookups",
			"OK||Service Unavailable\nimage/png\ntext/css; charset=utf-8\napplication/octet-stream\n",
			true,
			{ audit: true },
		);
	});

	// HTTPS: the server runs on its own thread while `main` asks it three
	// things with curl (through System.Process, which blocks its thread) —
	// two requests over TLS, then plain HTTP to the TLS port, which must fail
	// at once rather than hang (curl's exit 52 or 56 — an empty reply or a
	// reset, depending on timing — and not 28, its timeout). (Not pinned to
	// TLS 1.3: the system curl's SecureTransport backend stops at 1.2.)
	function tls_program(port: number, cert: string, key: string): string {
		const dir = path.resolve("test/fixtures/http_server");
		return `
import System
import System::Stream

func serve = (ref HttpServer server {}, int count) {
	var n = 0
	while n < count {
		var conn = server.accept() !! return
		match conn.read_request() {
			case .ok(req) {
				var _ = conn.respond(200, "text/plain", "\\{conn.is_secure()} \\{req.method} \\{req.path} \\{req.body}")
			}
			case .fail(e) {
				var _ = 0
			}
		}
		n += 1
	}
}

func curl = (Array<string> args) {
	match Process.run("curl", args) {
		case .ok(res) -> Console.write_line("[\\{res.stdout}] \\{res.exit_code}")
		case .fail(e) -> Console.write_line("no curl")
	}
}

pub func main = () {
	var server = HttpServer.listen_tls(${port}, 16, "${dir}/${cert}", "${dir}/${key}")
	Console.write_line("open \\{server.is_open()} secure \\{server.is_secure()}")
	if !server.is_open() {
		return
	}
	async {
		const t = Thread(serve(ref server, 3)).start()
		curl(["-sk", "--max-time", "10", "https://127.0.0.1:${port}/a"])
		curl(["-sk", "--max-time", "10", "-d", "hello", "https://127.0.0.1:${port}/b"])
		match Process.run("curl", ["-s", "--max-time", "10", "http://127.0.0.1:${port}/plain"]) {
			case .ok(res) -> Console.write_line("plain refused \\{res.exit_code == 52 || res.exit_code == 56}")
			case .fail(e) -> Console.write_line("no curl")
		}
		t.wait()
	}
}
`;
	}

	const tls_expected =
		"open true secure true\n" +
		"[true GET /a ] 0\n" +
		"[true POST /b hello] 0\n" +
		"plain refused true\n";

	test("listen_tls serves HTTPS with an EC (PKCS#8) key", async () => {
		await build_and_check_output(
			tls_program(18131, "ec_cert.pem", "ec_key.pem"),
			"http_server_tls_ec",
			tls_expected,
			true,
			{ audit: true },
		);
	});

	test("listen_tls serves HTTPS with an RSA key", async () => {
		await build_and_check_output(
			tls_program(18132, "rsa_cert.pem", "rsa_key.pem"),
			"http_server_tls_rsa",
			tls_expected,
			true,
			{ audit: true },
		);
	});

	test("a TLS client that never finishes its handshake times out", async () => {
		// One client sends nothing at all; the next sends the first byte of a
		// ClientHello and stalls. Each must time out instead of holding the
		// connection open.
		const dir = path.resolve("test/fixtures/http_server");
		const input = `
import System
import System::Stream

func serve = (ref HttpServer server {}, int count) {
	var n = 0
	while n < count {
		var conn = server.accept() !! return
		conn.timeout_ms = 200
		match conn.read_request() {
			case .ok(req) -> Console.write_line("ok")
			case .fail(e) {
				const timed_out = match e {
					case .timed_out -> true
					case _ -> false
				}
				Console.write_line("timed out \\{timed_out}")
			}
		}
		n += 1
	}
}

pub func main = () {
	var server = HttpServer.listen_tls(18134, 16, "${dir}/ec_cert.pem", "${dir}/ec_key.pem")
	if !server.is_open() {
		Console.write_line("listen failed")
		return
	}
	async {
		const handler = Coroutine(serve(ref server, 2)).start()
		var silent = Tcp.connect("127.0.0.1", 18134)
		const first = silent.recv(16)
		Console.write_line("silent closed \\{first.length == 0}")
		var partial = Tcp.connect("127.0.0.1", 18134)
		var _ = partial.send("\\x16")
		const second = partial.recv(16)
		Console.write_line("partial closed \\{second.length == 0}")
		handler.wait()
	}
}
`;
		await build_and_check_output(
			input,
			"http_server_tls_timeout",
			"timed out true\nsilent closed true\ntimed out true\npartial closed true\n",
			true,
			{ audit: true },
		);
	});

	test("listen_tls fails with last_error 7 for a missing file or a key that doesn't match", async () => {
		const dir = path.resolve("test/fixtures/http_server");
		const input = `
import System
import System::Stream

pub func main = () {
	const missing = HttpServer.listen_tls(18133, 16, "${dir}/nope.pem", "${dir}/ec_key.pem")
	Console.write_line("missing \\{missing.is_open()} \\{missing.last_error}")
	const mismatched = HttpServer.listen_tls(18133, 16, "${dir}/ec_cert.pem", "${dir}/rsa_key.pem")
	Console.write_line("mismatched \\{mismatched.is_open()} \\{mismatched.last_error}")
	const plain = HttpServer.listen(18133, 16)
	Console.write_line("plain \\{plain.is_open()} \\{plain.is_secure()} \\{plain.last_error}")
}
`;
		await build_and_check_output(
			input,
			"http_server_tls_failures",
			"missing false 7\nmismatched false 7\nplain true false 0\n",
			true,
			{ audit: true },
		);
	});
});
