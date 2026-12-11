import { describe, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";

// I/O waits report cancellation (docs/CANCELLATION.md): `Tcp.accept` and
// `HttpServer.accept` fail with `Cancelled.cancelled`, and
// `HttpConnection.read_request` fails with `.cancelled`, when the task waiting
// in them is asked to cancel.

describe("I/O waits report cancellation", () => {
	test("a parked accept and a parked read_request fail with cancelled", async () => {
		const input = `
import System
import System::Stream

func accept_tcp = (ref Tcp listener {}, out string) {
	var conn = listener.accept() !! return "tcp accept cancelled"
	return "accepted"
}

func accept_http = (ref HttpServer server {}, out string) {
	var conn = server.accept() !! return "http accept cancelled"
	return "accepted"
}

func read_one = (ref HttpServer server {}, out string) {
	var conn = server.accept() !! return "accept cancelled"
	var outcome = "request"
	match conn.read_request() {
		case .ok(req) -> outcome = "request"
		case .fail(e) {
			outcome = match e {
				case .cancelled -> "read cancelled"
				case _ -> "read failed"
			}
		}
	}
	return outcome
}

pub func main = () {
	var tcp = Tcp.listen(18161, 4)
	var http = HttpServer.listen(18162, 4)
	var idle = HttpServer.listen(18163, 4)
	async {
		var a = Coroutine(accept_tcp(ref tcp)).start()
		var b = Thread(accept_http(ref http)).start()
		var c = Coroutine(read_one(ref idle)).start()
		var client = Tcp.connect("127.0.0.1", 18163)   // connects, never sends
		Time.sleep_ms(50)
		a.cancel()
		b.cancel()
		c.cancel()
		Console.write_line(a.result() !! "lost")
		Console.write_line(b.result() !! "lost")
		Console.write_line(c.result() !! "lost")
		client.close()
	}
}
`;
		await build_and_check_output(
			input,
			"io_cancelled",
			"tcp accept cancelled\nhttp accept cancelled\nread cancelled\n",
			true,
		);
	});
});
