import { describe, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output.ts";

// A literal returned through a plain `out` is owned by the caller but not
// copied: its bytes live in the returned-literal section, which every free
// skips (build.ts C_STATIC_LIT_RUNTIME). The audit runtime flags a free of
// those bytes (a stale free) and a leak alike.
describe("a returned string literal", () => {
	const prelude = `import System

func name = (out string) {
	return "rex"
}

func empty = (out string) {
	return ""
}

mv struct Pet {
	mv label = "x".copy()
}
`;

	const cases: [string, string, string][] = [
		["bound and freed", `const n = name()\n\tConsole.write_line(n)`, "rex"],
		[
			"called in a loop",
			`var i = 0\n\twhile i < 3; i += 1 {\n\t\tConsole.write(name())\n\t}\n\tConsole.write_line("")`,
			"rexrexrex",
		],
		["concatenated", `const n = name() + "!"\n\tConsole.write_line(n)`, "rex!"],
		[
			"written with set",
			`var n = name()\n\tif n.length > 0 {\n\t\tn.set(0, 'R')\n\t}\n\tConsole.write_line(n + " " + name())`,
			"Rex rex",
		],
		[
			"stored in a field",
			`var p = Pet()\n\tp.label = name()\n\tConsole.write_line(p.label)`,
			"rex",
		],
		["reassigned", `var n = name()\n\tn = "other".copy()\n\tConsole.write_line(n)`, "other"],
		["empty", `const e = empty()\n\tConsole.write_line("[\\{e}]")`, "[]"],
		[
			"pushed to a list",
			`var xs = List<string>()\n\txs.push(name())\n\txs.push(name())\n\tconst second = xs.at_or(1, "-")\n\tConsole.write_line("\\{xs.length} " + second)`,
			"2 rex",
		],
	];

	for (const [label, body, out] of cases) {
		const slug = label.replaceAll(" ", "_");
		for (const arch of ["c", "aarch64"] as const) {
			test(`${label} (${arch})`, async () => {
				await build_and_check_output(
					`${prelude}\npub func main = () {\n\t${body}\n}\n`,
					`string_return_literal_${slug}_${arch}`,
					out,
					true,
					{ arches: [arch] },
				);
			});
		}
	}
});
