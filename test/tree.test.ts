import { describe, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output.ts";
import { output_batch } from "./output_batch.ts";

const batch = output_batch("tree");

describe("Tree<T> add and value", () => {
	batch.test(
		"add single node and read back",
		`
var Tree<int> t = Tree<int>()
t.add(42)
if t.count > 0 {
  var int v = t.first()
  Console.write("\\{v}")
}
`,
		"tree_add_single",
		"42",
	);

	batch.test(
		"add multiple nodes preserves order",
		`
var Tree<int> t = Tree<int>()
t.add(10)
t.add(20)
t.add(30)
for i of 0 .. t.count {
  var int v = t.at(i)
  if i > 0 {
    Console.write(" ")
  }
  Console.write("\\{v}")
}
`,
		"tree_add_order",
		"10 20 30",
	);

	batch.test(
		"length tracks additions",
		`
var Tree<int> t = Tree<int>()
var int l0 = t.length()
t.add(1)
var int l1 = t.length()
t.add(2)
t.add(3)
var int l3 = t.length()
Console.write("\\{l0} \\{l1} \\{l3}")
`,
		"tree_length",
		"0 1 3",
	);

	batch.test(
		"empty tree length is zero",
		`
var Tree<int> t = Tree<int>()
Console.write("\\{t.length()}")
`,
		"tree_empty_length",
		"0",
	);

	batch.test(
		"add negative values",
		`
var Tree<int> t = Tree<int>()
t.add(-5)
t.add(-10)
for i of 0 .. t.count {
  var int v = t.at(i)
  if i > 0 {
    Console.write(" ")
  }
  Console.write("\\{v}")
}
`,
		"tree_negative",
		"-5 -10",
	);
});

describe("Tree<T> child pointers", () => {
	batch.test(
		"set_left and read back",
		`
var Tree<int> t = Tree<int>()
var int root = t.count
t.add(0)
var int lc = t.count
t.add(10)
t.set_left(root, lc)
var int left_idx = t.left(root)
if left_idx >= 0 {
  var int lv = t.at(left_idx)
  Console.write("\\{lv}")
}
`,
		"tree_left",
		"10",
	);

	batch.test(
		"set_right and read back",
		`
var Tree<int> t = Tree<int>()
var int root = t.count
t.add(0)
var int rc = t.count
t.add(20)
t.set_right(root, rc)
var int right_idx = t.right(root)
if right_idx >= 0 {
  var int rv = t.at(right_idx)
  Console.write("\\{rv}")
}
`,
		"tree_right",
		"20",
	);

	batch.test(
		"left of childless node is -1",
		`
var Tree<int> t = Tree<int>()
t.add(0)
var int l = t.left(0)
Console.write("\\{l}")
`,
		"tree_no_left",
		"-1",
	);

	batch.test(
		"right of childless node is -1",
		`
var Tree<int> t = Tree<int>()
t.add(0)
var int r = t.right(0)
Console.write("\\{r}")
`,
		"tree_no_right",
		"-1",
	);

	batch.test(
		"build binary tree with two children",
		`
var Tree<int> t = Tree<int>()
var int root = t.count
t.add(1)
var int lc = t.count
t.add(2)
var int rc = t.count
t.add(3)
t.set_left(root, lc)
t.set_right(root, rc)
var int li = t.left(root)
var int ri = t.right(root)
if li >= 0 && ri >= 0 {
  var int lv = t.at(li)
  var int rv = t.at(ri)
  Console.write("\\{lv} \\{rv}")
}
`,
		"tree_binary",
		"2 3",
	);
});

describe("Tree<T> count_nodes", () => {
	batch.test(
		"single node count is 1",
		`
var Tree<int> t = Tree<int>()
t.add(0)
Console.write("\\{t.count_nodes(0)}")
`,
		"tree_count_single",
		"1",
	);

	batch.test(
		"count empty subtree is 0",
		`
var Tree<int> t = Tree<int>()
Console.write("\\{t.count_nodes(-1)}")
`,
		"tree_count_empty",
		"0",
	);

	batch.test(
		"count balanced tree",
		`
var Tree<int> t = Tree<int>()
var int root = t.count
t.add(0)
var int lc = t.count
t.add(0)
var int rc = t.count
t.add(0)
t.set_left(root, lc)
t.set_right(root, rc)
Console.write("\\{t.count_nodes(root)}")
`,
		"tree_count_balanced",
		"3",
	);

	batch.test(
		"count left-heavy tree",
		`
var Tree<int> t = Tree<int>()
var int root = t.count
t.add(0)
var int lc = t.count
t.add(0)
t.set_left(root, lc)
var int llc = t.count
t.add(0)
t.set_left(lc, llc)
Console.write("\\{t.count_nodes(root)}")
`,
		"tree_count_left_heavy",
		"3",
	);
});

describe("Tree<T> recursive traversal", () => {
	batch.test(
		"sum all node values via recursion",
		`
var Tree<int> t = Tree<int>()
func sum_tree = (Tree<int> tree, int idx, out int) {
  if idx >= 0 && idx < tree.count {
    var int v = tree.at(idx)
    return v + sum_tree(tree, tree.left(idx)) + sum_tree(tree, tree.right(idx))
  }
  return 0
}
var int root = t.count
t.add(10)
var int lc = t.count
t.add(20)
var int rc = t.count
t.add(30)
t.set_left(root, lc)
t.set_right(root, rc)
var int total = sum_tree(t, root)
Console.write("\\{total}")
`,
		"tree_sum_recursive",
		"60",
	);
});

// Tree stored its values with the int-only buffer primitives, so any other
// element type failed to compile.
describe("Tree<T> with non-int elements", () => {
	for (const arch of ["c", "aarch64"] as const) {
		test(`string and struct values (${arch})`, async () => {
			await build_and_check_output(
				`
import System
struct Point {
	var int x
	var int y
}
pub func main = () {
	var t = Tree<string>()
	t.add("root".copy())
	t.add("leaf".copy())
	var p = Tree<Point>()
	p.add(Point(3, 4))
	if t.length() > 1 && p.length() > 0 {
		Console.write(t.first() + " " + t.at(1) + " \\{p.at(0).x},\\{p.at(0).y}")
	}
}
`,
				`tree_non_int_${arch}`,
				"root leaf 3,4",
				true,
				{ arches: [arch], audit: true },
			);
		});
	}
});

describe("binarytrees", () => {
	// Mirrors the binarytrees benchmark using the arena Tree (single flat Buffer +
	// int child indices) instead of `mv`-owned node pointers. Same shape of work
	// -- recursively build a tree, traverse/count it, and bulk create/destroy --
	// but with one owner so there is nothing to leak.

	describe("arena binary tree", () => {
		batch.test(
			"build, count, and bulk-recreate an arena tree",
			`
var Tree<int> t = Tree<int>()
func build = (ref Tree<int> tree, int depth, int parent, bool left) {
  var int idx = tree.count
  tree.add(0)
  if parent >= 0 {
    if left {
      tree.set_left(parent, idx)
    } else {
      tree.set_right(parent, idx)
    }
  }
  if depth > 0 {
    build(ref tree, depth - 1, idx, true)
    build(ref tree, depth - 1, idx, false)
  }
}
build(ref t, 3, -1, false)
var int root_count = t.count_nodes(0)
var int total = 0
var int i = 0
while i < 20 {
  var Tree<int> tmp = Tree<int>()
  build(ref tmp, 2, -1, false)
  total = total + tmp.count_nodes(0)
  i = i + 1
}
Console.write("root=\\{root_count} loop=\\{total}\\n")
`,
			"arena_binarytrees",
			"root=15 loop=140\n",
		);
	});
});
