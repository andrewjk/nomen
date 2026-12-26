import { execFileSync } from "node:child_process";

import { describe, expect, test } from "vitest";

import { is_apple_tag } from "../src/build_common/apple_tags.ts";
import build_and_check_output from "./build_and_check_output";

describe.skipIf(process.platform !== "darwin")("Apple's struct names in a GUI build", () => {
	test("every capitalized tag of the installed SDK is known", () => {
		const imports = "#import <Foundation/Foundation.h>\n#import <Cocoa/Cocoa.h>\n";
		const headers = execFileSync("clang", ["-E", "-P", "-x", "objective-c", "-"], {
			input: imports,
			encoding: "utf8",
			maxBuffer: 256 * 1024 * 1024,
		});
		const attributes = String.raw`(?:__attribute__\(\((?:[^()]|\([^()]*\))*\)\)\s*)*`;
		const tag = new RegExp(String.raw`\b(?:struct|union|enum)\s+${attributes}([A-Z]\w*)`, "g");
		const tags = new Set(Array.from(headers.matchAll(tag), (m) => m[1]));
		expect(tags.size).toBeGreaterThan(1000);
		expect([...tags].filter((name) => !is_apple_tag(name))).toEqual([]);
	});

	test("a program's own types can have them", async () => {
		await build_and_check_output(
			`
import System
import System::Controls
import System::IO

struct Point {
	var int x
	var int y
}

mv struct Marker {
	var Point at
	mv string label
}

func links_window = (Window w) {
	w.set_title("unused")
}

pub func main = () {
	const m = Marker(Point(3, 4), "here")
	match File.info("/") {
		case .ok(info) -> Console.write("\\{m.at.x} \\{m.at.y} \\{m.label} \\{info.is_directory()}")
		case .fail(e) -> Console.write("failed")
	}
}
`,
			"apple_tag_names",
			"3 4 here true",
			true,
			{ platform: "macos", audit: false },
		);
	});
});
