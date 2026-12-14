import { describe, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output.ts";
import { output_batch } from "./output_batch.ts";

const batch = output_batch("containers");

// The arena adders are void (they mutate via `ref self`); a node's index is the
// container's count read BEFORE the add. This sidesteps a compiler limitation
// where capturing the return of a library struct's `ref self` method marks the
// receiver unusable. Read-only method results are captured freely.

describe("arena containers", () => {
	batch.test(
		"LinkedList<int> add, link, traverse",
		`
var LinkedList<int> list = LinkedList<int>()
var int a = list.count
list.add(10)
var int b = list.count
list.add(20)
var int c = list.count
list.add(30)
list.set_next(a, b)
list.set_next(b, c)
var int sum = 0
var int cur = list.head
while cur >= 0 && cur < list.count {
  sum = sum + list.at(cur)
  cur = list.next_at(cur)
}
Console.write("len=\\{list.length()} sum=\\{sum}\\n")
`,
		"arena_linkedlist",
		"len=3 sum=60\n",
	);

	batch.test(
		"Tree<int> build and count nodes",
		`
var Tree<int> t = Tree<int>()
var int l = t.count
t.add(0)
var int ll = t.count
t.add(0)
var int lr = t.count
t.add(0)
t.set_left(l, ll)
t.set_right(l, lr)
var int root = t.count
t.add(0)
t.set_left(root, l)
Console.write("nodes=\\{t.length()} count=\\{t.count_nodes(root)}\\n")
`,
		"arena_tree",
		"nodes=4 count=4\n",
	);

	batch.test(
		"Graph<int> add nodes and edges",
		`
var Graph<int> g = Graph<int>()
var int a = g.node_count
g.add_node(1)
var int b = g.node_count
g.add_node(2)
var int c = g.node_count
g.add_node(3)
g.add_edge(a, b)
g.add_edge(a, c)
g.add_edge(b, c)
var int total = 0
var int e = g.edges_of(a)
while e != -1 {
  var int target = g.edge_target(e)
  total = total + g.at(target)
  e = g.next_edge(e)
}
Console.write("nodes=\\{g.node_length()} edges_from_a=\\{total}\\n")
`,
		"arena_graph",
		"nodes=3 edges_from_a=5\n",
	);

	test("LinkedList<Elephant> store and retrieve class pointers", async () => {
		const input = `
mv struct Elephant {
  var char letter
  var bool visited = false
}

var LinkedList<Elephant> list = LinkedList<Elephant>()
var Elephant a = Elephant('A')
var Elephant b = Elephant('B')
var Elephant c = Elephant('C')
var int ia = list.count
list.add(mv a)
var int ib = list.count
list.add(mv b)
var int ic = list.count
list.add(mv c)
list.set_next(ia, ib)
list.set_next(ib, ic)
for i of 0 .. list.count {
  var Elephant cur = list.at(i)
  cur.visited = true
}
for i of 0 .. list.count {
  var Elephant cur = list.at(i)
  if i > 0 {
    Console.write(" ")
  }
  Console.write("\\{cur.letter}")
}
Console.write("\\n")
`;
		// Elephants are moved into the list (ownership transfers), so they
		// aren't freed at scope exit. The container doesn't free stored
		// values on destroy yet — known limitation. Type safety (no UAF)
		// is the guarantee; the leak is expected.
		await build_and_check_output(input, "linkedlist_class", "A B C\n");
	});

	batch.test(
		"Tree<Box<Elephant>> store and traverse boxed elements",
		`
mv struct Elephant {
  var char letter
  var bool visited = false
}

var Tree<Box<Elephant>> t = Tree<Box<Elephant>>()
var int root = t.count
t.add(Box<Elephant>(Elephant('R')))
var int left = t.count
t.add(Box<Elephant>(Elephant('L')))
var int right = t.count
t.add(Box<Elephant>(Elephant('R')))
t.set_left(root, left)
t.set_right(root, right)
for i of 0 .. t.count {
  var Box<Elephant> e = t.at(i)
  e.visited = true
}
for i of 0 .. t.count {
  var Box<Elephant> e = t.at(i)
  if i > 0 {
    Console.write(" ")
  }
  Console.write("\\{e.letter}")
}
Console.write("\\n")
`,
		"tree_class",
		"R L R\n",
	);

	batch.test(
		"Graph<Elephant> store and traverse class pointers",
		`
mv struct Elephant {
  var char letter
  var bool visited = false
}

var Graph<Elephant> g = Graph<Elephant>()
var int a = g.node_count
g.add_node(Elephant('A'))
var int b = g.node_count
g.add_node(Elephant('B'))
var int c = g.node_count
g.add_node(Elephant('C'))
g.add_edge(a, b)
g.add_edge(a, c)
for i of 0 .. g.node_count {
  var Elephant e = g.at(i)
  e.visited = true
}
for i of 0 .. g.node_count {
  var Elephant e = g.at(i)
  if i > 0 {
    Console.write(" ")
  }
  Console.write("\\{e.letter}")
}
Console.write("\\n")
`,
		"graph_class",
		"A B C\n",
	);
});

describe("lru", () => {
	test("lru -- build", async () => {
		const input = `
import System
import Map
import Buffer
import Init
import int

pub func main = () {
	var int size = 10
	var int n = 100

	var int M = size * 10
	// The divisor contract needs a provably non-zero modulus; clamp once
	// (a no-op for every real size).
	if M < 1 {
		M = 1
	}
	var int rng0_state = 0
	var int rng1_state = 1

	var Map<int, int> lru = Map<int, int>()
	var Buffer<int> order = Buffer<int>()
	order.alloc_int(size)
	var int order_len = 0

	var int hit = 0
	var int missed = 0

	var int i = 0
	// order was just allocated to size; hoist the equivalence so the
	// inner accesses (indexed by order_len <= size) verify against
	// order.cap without per-iteration guards.
	if size <= order.cap {
		while i < n {
		rng0_state = (1103515245 * rng0_state + 12345) % 2147483648
		var int n0 = rng0_state % M

		if lru.has(n0) {
			lru.set(n0, n0)
			var int find = 0
			while find < order_len {
				if find >= 0 && find < order.cap && order.load_int(find) == n0 {
					if find < order_len - 1 {
						var int sh = find
						while sh < order_len - 1 {
							if sh >= 0 && sh < order.cap && sh + 1 < order.cap {
								order.store_int(sh, order.load_int(sh + 1))
							}
							sh = sh + 1
						}
					}
					if order_len - 1 >= 0 && order_len - 1 < order.cap {
						order.store_int(order_len - 1, n0)
					}
					break
				}
				find = find + 1
			}
		} else {
			switch {
				case order_len >= size {
					var int oldest = order.load_int(0)
					lru.remove(oldest)
					var int j = 0
					while j < order_len - 1 {
						if j >= 0 && j < order.cap && j + 1 < order.cap {
							order.store_int(j, order.load_int(j + 1))
						}
						j = j + 1
					}
					if order_len - 1 >= 0 && order_len - 1 < order.cap {
						order.store_int(order_len - 1, n0)
					}
					lru.set(n0, n0)
				}
				case _ {
					if order_len >= 0 && order_len < order.cap {
						order.store_int(order_len, n0)
					}
					order_len = order_len + 1
					lru.set(n0, n0)
				}
			}
		}

		rng1_state = (1103515245 * rng1_state + 12345) % 2147483648
		var int n1 = rng1_state % M

		if lru.has(n1) {
			hit = hit + 1
			var int find2 = 0
			while find2 < order_len {
				if find2 >= 0 && find2 < order.cap && order.load_int(find2) == n1 {
					if find2 < order_len - 1 {
						var int sh2 = find2
						while sh2 < order_len - 1 {
							if sh2 >= 0 && sh2 < order.cap && sh2 + 1 < order.cap {
								order.store_int(sh2, order.load_int(sh2 + 1))
							}
							sh2 = sh2 + 1
						}
					}
					if order_len - 1 >= 0 && order_len - 1 < order.cap {
						order.store_int(order_len - 1, n1)
					}
					break
				}
				find2 = find2 + 1
			}
		} else {
			missed = missed + 1
		}

		i = i + 1
	}
	}

	Console.write("\\{hit}\\n")
	Console.write("\\{missed}\\n")
}
`;
		await build_and_check_output(input, "lru_small", "4\n96", true);
	});
});
