import { expect, describe, test } from "vite-plus/test";

import parse from "../src/parse";
import { output_batch } from "./output_batch";
import parse_with_imports from "./parse_with_imports";

const batch = output_batch("init_final");

describe("custom init build", () => {
	batch.test(
		"struct with custom init",
		`
struct Counter {
    var int count

    func #init = (ref self, int start) {
        self.count = start
    }
}

const c = Counter(5)
Console.write("\\{c.count}")
`,
		"custom_init",
		"5",
	);

	batch.test(
		"struct with custom init and computed field",
		`
struct Point {
    var int x
    var int y
    var int sum

    func #init = (ref self, int x, int y) {
        self.x = x
        self.y = y
        self.sum = x + y
    }
}

const p = Point(3, 4)
Console.write("\\{p.sum}")
`,
		"custom_init_computed",
		"7",
	);

	batch.test(
		"struct with custom init using default field",
		`
struct Config {
    var int timeout = 30
    var int retries

    func #init = (ref self, int retries) {
        self.retries = retries
    }
}

const cfg = Config(3)
Console.write("\\{cfg.timeout}")
`,
		"custom_init_default",
		"30",
	);

	batch.test(
		"pub struct with pub init",
		`
pub mv struct Widget {
    mv string name

    pub func #init = (ref self, string name) {
        self.name = name.copy()
    }
}

const w = Widget("test")
Console.write(w.name)
`,
		"pub_init",
		"test",
	);
});

describe("#init and #destroy parse errors", () => {
	test("#init outside struct", () => {
		const input = `
func #init = (int x) {
    Console.write(x)
}
`;
		const parsed = parse(input);
		expect(parsed.errors.length).toBeGreaterThan(0);
	});
});

describe("auto-destroy enforcement", () => {
	batch.test(
		"auto-destroy runs at scope exit",
		`
mv struct Resource {
    var int handle

    func #destroy = (ref self) {
        self.handle = 0
    }
}

const r = Resource(42)
Console.write("\\{r.handle}")
`,
		"auto_destroy_basic",
		"42",
	);

	batch.test(
		"auto-destroy on second instance",
		`
mv struct Resource {
    var int handle

    func #destroy = (ref self) {
        self.handle = 0
    }
}

const r1 = Resource(1)
const r2 = Resource(2)
Console.write("\\{r2.handle}")
`,
		"auto_destroy_second",
		"2",
	);

	test("struct without destroy block produces no error", () => {
		const input = `
struct Counter {
    var int count

    func reset = (ref self) {
        self.count = 0
    }
}

const c = Counter(5)
Console.write("\\{c.count}")
`;
		const parsed = parse_with_imports(input);
		expect(parsed.errors).toEqual([]);
	});
});

describe("mv on return", () => {
	batch.test(
		"returning struct field does not mv the struct",
		`
mv struct Resource {
    var int handle

    func #destroy = (ref self) {
        self.handle = 0
    }
}

func get_handle = (out int) {
    const r = Resource(42)
    return r.handle
}

Console.write("\\{get_handle()}")
`,
		"return_field_no_move",
		"42",
	);
});

describe("ownership transfer", () => {
	batch.test(
		"struct assigned to struct field via init",
		`
mv struct Inner {
    var int value

    func #destroy = (ref self) {
        self.value = 0
    }
}

mv struct Outer {
    mv Inner child
}

var inner = Inner(42)
var outer = Outer(Inner(1))
outer.child = mv inner
Console.write("\\{outer.child.value}")
`,
		"assign_to_field",
		"42",
	);

	batch.test(
		"recursive destroy of struct fields",
		`
mv struct File {
    var int handle

    func #destroy = (ref self) {
        self.handle = 0
    }
}

mv struct FileManager {
    var int id
    mv File file
}

var f = File(10)
const mgr = FileManager(1, mv f)
Console.write("\\{mgr.id}")
`,
		"recursive_destroy",
		"1",
	);
});
