import { output_batch } from "./output_batch";

const batch = output_batch("nullable_ref");

// Originally used `ref Node?` fields (now disallowed for soundness). Rewritten
// to use the arena LinkedList: a flat buffer of value+next-index slots with a
// single owner, so there is no dangling borrow. -1 plays the role of "null".

batch.test(
	"arena linked list - basic",
	`
import System

pub func main = () {
    var LinkedList<int> list = LinkedList<int>()
    list.add(1)
    list.add(2)
    if list.count > 0 {
        var int a = list.at(0)
        Console.write("a.value=\\{a} ")
    }
    if list.count > 1 {
        var int b = list.at(1)
        Console.write("b.value=\\{b}\\n")
    }
}
`,
	"nullable_ref_basic",
	"a.value=1 b.value=2\n",
	{ raw: true },
);

batch.test(
	"arena linked list - empty next is -1",
	`
import System

pub func main = () {
    var LinkedList<int> list = LinkedList<int>()
    list.add(1)
    if list.next_at(0) == -1 {
        Console.write("next is null\\n")
    }
}
`,
	"nullable_ref_null_check",
	"next is null\n",
	{ raw: true },
);

batch.test(
	"ref struct param field access",
	`
import System

struct Point {
    var int x
    var int y
}

func printX = (ref Point p) {
    Console.write("\\{p.x}")
}

pub func main = () {
    var Point pt = Point(5, 10)
    printX(ref pt)
}
`,
	"ref_struct_param",
	"5",
	{ raw: true },
);

batch.test(
	"ref struct param field assignment",
	`
import System

struct Point {
    var int x
    var int y
}

func setX = (ref Point p, int val) {
    p.x = val
}

pub func main = () {
    var Point pt = Point(0, 0)
    setX(ref pt, 42)
    Console.write("\\{pt.x}")
}
`,
	"ref_struct_assign",
	"42",
	{ raw: true },
);

batch.test(
	"ref struct param bool field in while",
	`
import System

struct Item {
    var int value
    var bool done = false
}

func process = (ref Item i) {
    while !i.done {
        Console.write("\\{i.value}")
        i.done = true
    }
}

pub func main = () {
    var Item x = Item(7)
    process(ref x)
}
`,
	"ref_struct_bool",
	"7",
	{ raw: true },
);
