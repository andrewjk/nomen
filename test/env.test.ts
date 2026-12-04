import { describe, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";

// Env reads and changes this program's environment; a child process started
// afterwards inherits the change.
describe("Env", () => {
	test("get, has, set, remove, and a child sees the change", async () => {
		const input = `import System

pub func main = () {
	const home = Env.get("HOME")
	Console.write_line("\\{home != null} \\{Env.get("NOMEN_ENV_TEST") ?? "unset"} \\{Env.has("NOMEN_ENV_TEST")}")
	var _ = Env.set("NOMEN_ENV_TEST", "one")
	var _ = Env.set("NOMEN_ENV_TEST", "two=2")
	Console.write_line("\\{Env.get("NOMEN_ENV_TEST") ?? "unset"} \\{Env.has("NOMEN_ENV_TEST")} \\{Env.set("A=B", "x")}")
	var _ = Env.set("NOMEN_ENV_EMPTY", "")
	Console.write_line("[\\{Env.get("NOMEN_ENV_EMPTY") ?? "unset"}]")
	var _ = Env.remove("NOMEN_ENV_TEST")
	Console.write_line("\\{Env.get("NOMEN_ENV_TEST") ?? "unset"} \\{Env.has("NOMEN_ENV_TEST")}")
	var _ = Env.set("NOMEN_ENV_CHILD", "seen")
	match Process.shell("printf %s \\"$NOMEN_ENV_CHILD\\"") {
		case .ok(out) -> Console.write_line(out.stdout)
		case .fail(e) -> Console.write_line("spawn failed")
	}
}
`;
		await build_and_check_output(
			input,
			"env_api",
			"true unset false\ntwo=2 true false\n[]\nunset false\nseen\n",
			true,
			{ audit: true, js: true },
		);
	});
});
