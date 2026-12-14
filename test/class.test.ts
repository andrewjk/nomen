import { describe, test } from "vite-plus/test";

import { output_batch } from "./output_batch";

const batch = output_batch("class");

describe("class build", () => {
	batch.test(
		"class basic construction and field access",
		`
mv struct Point {
    var int x
    var int y
}

var p = Point(1, 2)
Console.write("\\{p.x},\\{p.y}")
`,
		"class_basic",
		"1,2",
	);

	batch.test(
		"class method call",
		`
mv struct Counter {
    var int count

    func increment = (ref self) {
        self.count = self.count + 1
    }
}

var c = Counter(0)
c.increment()
c.increment()
c.increment()
Console.write("\\{c.count}")
`,
		"class_method",
		"3",
	);

	batch.test(
		"class assignment shares reference",
		`
mv struct Cell {
    var int x
    var int y
}

var p = Box<Cell>(Cell(10, 20))
ref q = p
q.x = 99
Console.write("\\{p.x}")
`,
		"class_shared",
		"99",
	);

	batch.test(
		"class as function parameter",
		`
mv struct Point {
    var int x
    var int y
}

func getX = (Point p, out int) {
    return p.x
}

var p = Point(42, 7)
var result = getX(p)
Console.write("\\{result}")
`,
		"class_param",
		"42",
	);

	batch.test(
		"class with destroy",
		`
mv struct Resource {
    var int value

    func #destroy = (ref self) {
        self.value = 999
    }
}

func getValue = (Resource r, out int) {
    return r.value
}

var r = Resource(42)
var v = getValue(r)
Console.write("\\{v}")
`,
		"class_destroy",
		"42",
	);

	batch.test(
		"class field assignment",
		`
mv struct Point {
    var int x
    var int y
}

var p = Point(1, 2)
p.x = 10
p.y = 20
Console.write("\\{p.x},\\{p.y}\\n")
`,
		"class_field_assign",
		"10,20",
	);
});
