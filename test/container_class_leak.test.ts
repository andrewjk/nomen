import { describe, test } from "vite-plus/test";

import { output_batch } from "./output_batch";

const batch = output_batch("container_class_leak");

/*
 * Container-stored class leak
 *
 * When a class instance is moved into a generic container (List, LinkedList,
 * Tree, Graph), the container stores the pointer via Buffer.store_int (type-erased
 * 8 bytes).  On container destroy the Buffer is freed, but the class instance
 * itself is never freed — nothing tracks it.  With audit mode enabled, this
 * shows up as "LEAK: 1 allocation(s)".
 *
 * Array<Animal> does NOT leak — heap_class_arrays tracks arrays of classes
 * and frees them on scope exit.
 */

describe("container-stored class leak", () => {
	batch.test(
		"List<Animal> — stored class not freed on container destroy",
		`
mv struct Animal { var char letter }
if true {
	var List<Animal> list = List<Animal>()
	list.push(mv Animal('Z'))
}
Console.write("done\\n")
`,
		"leak_list",
		"done",
	);

	batch.test(
		"LinkedList<Animal> — stored class not freed on container destroy",
		`
mv struct Animal { var char letter }
if true {
	var LinkedList<Animal> list = LinkedList<Animal>()
	list.add(mv Animal('Z'))
}
Console.write("done\\n")
`,
		"leak_ll",
		"done",
	);

	batch.test(
		"Tree<Box<Animal>> — stored element freed on container destroy",
		`
mv struct Animal { var char letter }
if true {
	var Tree<Box<Animal>> t = Tree<Box<Animal>>()
	t.add(Box<Animal>(Animal('Z')))
}
Console.write("done\\n")
`,
		"leak_tree",
		"done",
	);

	batch.test(
		"Graph<Box<Animal>> — stored element freed on container destroy",
		`
mv struct Animal { var char letter }
if true {
	var Graph<Box<Animal>> g = Graph<Box<Animal>>()
	g.add_node(Box<Animal>(Animal('Z')))
}
Console.write("done\\n")
`,
		"leak_graph",
		"done",
	);
});
