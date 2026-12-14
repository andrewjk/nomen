import { expect, describe, test } from "vite-plus/test";

import build from "../src/build";
import parse from "../src/parse";
import { output_batch } from "./output_batch";
import parse_with_imports from "./parse_with_imports";
import test_error from "./test_error";

const batch = output_batch("bitset");

describe("bitset build", () => {
	batch.test(
		"single bitset value",
		`
bitset Options {
  case low
  case medium
  case high
}

var options = Options.high
Console.write("\\{options}")
`,
		"bitset_single",
		"4",
	);

	batch.test(
		"combine bitset options with or",
		`
bitset Flags {
  case read
  case write
  case execute
}

var flags = Flags.read | Flags.write
Console.write("\\{flags}")
`,
		"bitset_combine_or",
		"3",
	);

	batch.test(
		"combine all bitset options",
		`
bitset Perm {
  case read
  case write
  case exec
}

var p = Perm.read | Perm.write | Perm.exec
Console.write("\\{p}")
`,
		"bitset_combine_all",
		"7",
	);

	batch.test(
		"add option to existing bitset",
		`
bitset Flags {
  case read
  case write
}

var flags = Flags.read
flags = flags | Flags.write
Console.write("\\{flags}")
`,
		"bitset_add_option",
		"3",
	);

	batch.test(
		"check if bitset has option set",
		`
bitset Flags {
  case read
  case write
}

var flags = Flags.read | Flags.write
const has_write = (flags & Flags.write) == Flags.write
Console.write("\\{has_write}")
`,
		"bitset_check_option",
		"true",
	);

	batch.test(
		"check if bitset option not set",
		`
bitset Flags {
  case read
  case write
  case exec
}

var flags = Flags.read | Flags.write
const has_exec = (flags & Flags.exec) == Flags.exec
Console.write("\\{has_exec}")
`,
		"bitset_option_not_set",
		"false",
	);

	batch.test(
		"bitset with if condition",
		`
bitset Flags {
  case read
  case write
}

var flags = Flags.read | Flags.write
if (flags & Flags.write) == Flags.write {
  Console.write("writable")
} else {
  Console.write("readonly")
}
`,
		"bitset_if_condition",
		"writable",
	);

	batch.test(
		"bitset toggle with xor",
		`
bitset Flags {
  case read
  case write
}

var flags = Flags.read | Flags.write
flags = flags ^ Flags.write
Console.write("\\{flags}")
`,
		"bitset_toggle_xor",
		"1",
	);

	batch.test(
		"reassign bitset variable",
		`
bitset Options {
  case low
  case medium
  case high
}

var opts = Options.low
opts = Options.high
Console.write("\\{opts}")
`,
		"bitset_reassign",
		"4",
	);

	batch.test(
		"pub bitset",
		`
pub bitset Mode {
  case fast
  case safe
}

var m = Mode.fast | Mode.safe
Console.write("\\{m}")
`,
		"bitset_pub",
		"3",
	);

	batch.test(
		"bitset and to narrow options",
		`
bitset Flags {
  case read
  case write
  case exec
}

var flags = Flags.read | Flags.write | Flags.exec
var masked = flags & Flags.read
Console.write("\\{masked}")
`,
		"bitset_and_mask",
		"1",
	);

	batch.test(
		"bitset shorthand in var declaration",
		`
bitset Flags {
  case read
  case write
  case exec
}

var Flags f = .read
Console.write("\\{f}")
`,
		"bitset_shorthand_decl",
		"1",
	);

	batch.test(
		"bitset shorthand in assignment",
		`
bitset Flags {
  case read
  case write
}

var flags = Flags.read
flags = .write
Console.write("\\{flags}")
`,
		"bitset_shorthand_assign",
		"2",
	);

	batch.test(
		"bitset shorthand in comparison",
		`
bitset Flags {
  case read
  case write
}

var flags = Flags.read | Flags.write
if (flags & .write) == .write {
  Console.write("writable")
} else {
  Console.write("readonly")
}
`,
		"bitset_shorthand_compare",
		"writable",
	);

	test("bitset shorthand C output", () => {
		const input = `
bitset Flags {
  case read
  case write
}

func main = () {
  var Flags f = .read
  if f == .write {
    Console.write("write")
  }
}
`;
		const parsed = parse_with_imports(input);
		const result = build(parsed.root, { arch: "c" });
		expect(parsed.errors).toEqual([]);
		expect(result.code).toContain("Flags_read");
		expect(result.code).toContain("Flags_write");
	});
});

describe("bitset errors", () => {
	test("bitset without braces", () => {
		const input = `
bitset Options
`;
		const expected = [test_error(input, "Expected token", 3, 0)];
		const parsed = parse(input);
		expect(parsed.errors).toEqual(expected);
	});

	test("unknown bitset case", () => {
		const input = `
bitset Flags {
  case read
  case write
}

func main = () {
  var f = Flags.execute
}
`;
		const parsed = parse(input);
		expect(parsed.errors.length).toBeGreaterThan(0);
		expect(parsed.errors[0].message).toContain("Unknown bitset case");
	});
});
