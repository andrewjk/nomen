import path from "node:path";

import { describe, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";

// HttpServer / HttpConnection / HttpRequest (core/System/Stream): each test
// serves one request on a loopback port from a fiber while `main` plays the
// client over a plain Tcp socket, and checks both sides — what the server
// parsed and what the client got back.

// A fiber that accepts one connection, reads the request and prints what it
// parsed, then responds with `respond_body`'s statement.
function server_program(port: number, request: string, respond: string): string {
	return `
import System
import System::Stream

func serve_one = (ref HttpServer server {}) {
	var conn = server.accept()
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
		const handler = Fiber(serve_one(ref server)).start()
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
				"HTTP/1.1 201 Created|Content-Type: text/plain|Content-Length: 4|Connection: close||made\n",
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
				"HTTP/1.1 404 Not Found|Content-Type: text/plain; charset=utf-8|Content-Length: 10|Connection: close||Not Found\n",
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

	test("serve_file serves a file, refuses .. and 404s a missing one", async () => {
		// The binary runs from its build folder, so the fixture root is absolute.
		const root = path.resolve("test/fixtures/http_server");
		const input = `
import System
import System::Stream

func serve_one = (ref HttpServer server {}, string path) {
	var conn = server.accept()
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
		const handler = Fiber(serve_one(ref server, path)).start()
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
});
