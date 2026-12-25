import fs from "node:fs";
import path from "node:path";

import { describe, expect, test } from "vite-plus/test";

import build from "../src/build";
import check_output from "./check_output";
import { output_batch } from "./output_batch";
import parse_with_imports from "./parse_with_imports";

const batch = output_batch("directory");

const ARCHITECTURES = ["c", "aarch64"] as const;

describe("Directory helpers", () => {
	batch.test(
		"Directory.exists true for created, false for missing",
		`
var _ = Directory.create("dir_exists_test")
if Directory.exists("dir_exists_test") {
	if Directory.exists("dir_no_such_xyz") {
		Console.write("both")
	} else {
		Console.write("one")
	}
} else {
	Console.write("none")
}
`,
		"directory_exists",
		"one",
	);

	batch.test(
		"Directory.exists is false for a file, File.exists for a directory",
		`
var _ = Directory.create("kind_test_dir")
var _ = File.write_all("kind_test_file.txt", "x")
Console.write("\\{Directory.exists("kind_test_dir")} \\{Directory.exists("kind_test_file.txt")} ")
Console.write("\\{File.exists("kind_test_file.txt")} \\{File.exists("kind_test_dir")} ")
Console.write("\\{Directory.exists(".")} \\{File.exists(".")}")
`,
		"exists_file_or_directory",
		"true false true false true false",
	);

	batch.test(
		"Directory.list on missing path yields not_found",
		`
match Directory.list("dir_no_such_xyz_123") {
	case .ok(names) { Console.write("content?!") }
	case .fail(e) {
		match e {
			case .not_found -> Console.write("empty")
			case _ -> Console.write("other")
		}
	}
}
`,
		"directory_list_missing",
		"empty",
	);

	test("Directory.list returns created entry", async () => {
		const input = `
var _ = Directory.create("dir_list_test")
var _ = File.write_all("dir_list_test/only.txt", "x")
match Directory.list("dir_list_test") {
	case .ok(names) {
		for name of names {
			Console.write_line(name)
		}
	}
	case .fail(e) { Console.write("list failed") }
}
`;
		for (const arch of ARCHITECTURES) {
			const parsed = parse_with_imports(input, { arch });
			expect(parsed.errors).toEqual([]);
			const options = { arch, audit: true };
			const result = build(parsed.root, options);
			// Wipe any stale subdir from a previous run so the listing only
			// contains the single file this run creates (readdir order is
			// filesystem-dependent; a single entry makes the output deterministic).
			const folder = path.resolve(".", "test", "out", arch, `directory_list_entries_${arch}`);
			fs.rmSync(path.join(folder, "dir_list_test"), { recursive: true, force: true });
			await check_output(`directory_list_entries_${arch}`, result, "only.txt\n", options);
		}
	});

	batch.test(
		"Directory.create then Directory.remove",
		`
var _ = Directory.create("dir_remove_test")
var _ = Directory.remove("dir_remove_test")
if Directory.exists("dir_remove_test") {
	Console.write("still here")
} else {
	Console.write("gone")
}
`,
		"directory_remove",
		"gone",
	);
});
