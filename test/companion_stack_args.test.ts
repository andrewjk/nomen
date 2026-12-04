import { describe, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";

// A companion-C function (a `#raw("c")` body, compiled as C on aarch64) whose
// string arguments run past x7. The Nomen call ABI splits a string that
// starts in x7 — ptr in x7, len on the stack — where AAPCS64 would put the
// whole string on the stack; the companion declares that string as its two
// halves so the C body reads what the caller passed.
describe("companion-C stack arguments", () => {
	test("a string straddling x7 and the stack, then a stack scalar", async () => {
		const input = `
import System

struct Probe {
	func describe = (int op, string a, string b, string c, string d, int tail, mv out string) {
		#if META.arch != "js" {
			#raw("c") {
				long n = a.len + b.len + c.len + d.len;
				char *buf = malloc((size_t)n + 32);
				int k = snprintf(buf, 32, "%ld:", op);
				memcpy(buf + k, a.ptr, (size_t)a.len);
				memcpy(buf + k + a.len, b.ptr, (size_t)b.len);
				memcpy(buf + k + a.len + b.len, c.ptr, (size_t)c.len);
				memcpy(buf + k + a.len + b.len + c.len, d.ptr, (size_t)d.len);
				long m = k + n;
				m += snprintf(buf + m, 32, ":%ld", tail);
				return (nomen_string){ buf, m };
			}
		}
	}

	func five = (string a, string b, string c, string d, string e, out int) {
		#if META.arch != "js" {
			#raw("c") {
				return a.len + b.len * 10 + c.len * 100 + d.len * 1000 + e.len * 10000;
			}
		}
	}
}

pub func main = () {
	Console.write_line(Probe.describe(7, "a", "bb", "ccc", "dddd", 42))
	Console.write_line("\\{Probe.five("a", "bb", "ccc", "dddd", "eeeee")}")
}
`;
		await build_and_check_output(input, "companion_stack_args", "7:abbcccdddd:42\n54321\n", true, {
			audit: true,
		});
	});
});
