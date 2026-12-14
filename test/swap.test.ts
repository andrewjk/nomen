import { expect, describe, test } from "vite-plus/test";

import { output_batch } from "./output_batch";
import parse_with_imports from "./parse_with_imports";

const batch = output_batch("swap");

describe("swap", () => {
	batch.test(
		"swap class field between two structs",
		`
mv struct Box {
	var int value
}
mv struct Holder {
	mv Box content
}
var Holder h1 = Holder(mv Box(1))
var Holder h2 = Holder(mv Box(2))
h1.content = h2.content swap Box(0)
Console.write("\\{h1.content.value} \\{h2.content.value}")
`,
		"swap_fields",
		"2 0",
	);

	batch.test(
		"swap with no leak in audit mode",
		`
mv struct Box {
	var int value
}
mv struct Holder {
	mv Box content
}
var Holder h1 = Holder(mv Box(1))
var Holder h2 = Holder(mv Box(2))
h1.content = h2.content swap Box(0)
Console.write("done")
`,
		"swap_no_leak",
		"done",
	);

	batch.test(
		"swap with fresh replacement value",
		`
mv struct Box {
	var int value
}
mv struct Holder {
	mv Box content
}
var Holder h1 = Holder(mv Box(10))
var Holder h2 = Holder(mv Box(20))
h1.content = h2.content swap Box(99)
Console.write("\\{h1.content.value} \\{h2.content.value}")
`,
		"swap_fresh",
		"20 99",
	);

	batch.test(
		"swap frees old h1.content",
		`
mv struct Box {
	var int value
}
mv struct Holder {
	mv Box content
}
var Holder h1 = Holder(mv Box(1))
var Holder h2 = Holder(mv Box(2))
h1.content = h2.content swap Box(3)
Console.write("done")
`,
		"swap_frees_old",
		"done",
	);

	test("swap on non-matching type errors", () => {
		const input = `
mv struct Box {
	var int value
}
mv struct Holder {
	mv Box content
}
var Holder h1 = Holder(mv Box(1))
var Holder h2 = Holder(mv Box(2))
h1.content = h2.content swap 42
`;
		const parsed = parse_with_imports(input);
		expect(parsed.errors.length).toBeGreaterThan(0);
	});

	batch.test(
		"swap on top-level variable",
		`
mv struct Box {
	var int value
}
var Box a = Box(1)
var Box b = Box(2)
a = b swap Box(0)
Console.write("\\{a.value} \\{b.value}")
`,
		"swap_top_level",
		"2 0",
	);
});
