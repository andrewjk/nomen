import { describe, expect, test } from "vite-plus/test";

import build from "../src/build";
import { output_batch } from "./output_batch";
import { parse_raw } from "./parse_with_imports";

const batch = output_batch("graph");

describe("Graph<T> add_node and value", () => {
	batch.test(
		"add single node and read back",
		`
var Graph<int> g = Graph<int>()
g.add_node(42)
if g.node_count > 0 {
  var int v = g.first()
  Console.write("\\{v}")
}
`,
		"graph_add_single",
		"42",
	);

	batch.test(
		"add multiple nodes preserves order",
		`
var Graph<int> g = Graph<int>()
g.add_node(10)
g.add_node(20)
g.add_node(30)
for i of 0 .. g.node_count {
  var int v = g.at(i)
  if i > 0 {
    Console.write(" ")
  }
  Console.write("\\{v}")
}
`,
		"graph_add_order",
		"10 20 30",
	);

	batch.test(
		"node_length tracks additions",
		`
var Graph<int> g = Graph<int>()
var int n0 = g.node_length()
g.add_node(1)
var int n1 = g.node_length()
g.add_node(2)
g.add_node(3)
var int n3 = g.node_length()
Console.write("\\{n0} \\{n1} \\{n3}")
`,
		"graph_node_length",
		"0 1 3",
	);

	batch.test(
		"empty graph node_length is zero",
		`
var Graph<int> g = Graph<int>()
Console.write("\\{g.node_length()}")
`,
		"graph_empty",
		"0",
	);

	batch.test(
		"add negative values",
		`
var Graph<int> g = Graph<int>()
g.add_node(-1)
g.add_node(-100)
for i of 0 .. g.node_count {
  var int v = g.at(i)
  if i > 0 {
    Console.write(" ")
  }
  Console.write("\\{v}")
}
`,
		"graph_negative",
		"-1 -100",
	);
});

describe("Graph<T> edges", () => {
	batch.test(
		"add single edge and traverse",
		`
var Graph<int> g = Graph<int>()
g.add_node(1)
g.add_node(2)
g.add_edge(0, 1)
var int e = g.edges_of(0)
var int target = g.edge_target(e)
var int v = g.at(target)
Console.write("\\{v}")
`,
		"graph_single_edge",
		"2",
	);

	batch.test(
		"edge_length tracks edges",
		`
var Graph<int> g = Graph<int>()
g.add_node(1)
g.add_node(2)
g.add_node(3)
var int e0 = g.edge_length()
g.add_edge(0, 1)
var int e1 = g.edge_length()
g.add_edge(0, 2)
g.add_edge(1, 2)
var int e3 = g.edge_length()
Console.write("\\{e0} \\{e1} \\{e3}")
`,
		"graph_edge_length",
		"0 1 3",
	);

	batch.test(
		"first_edge of node with no edges is -1",
		`
var Graph<int> g = Graph<int>()
g.add_node(1)
var int e = g.edges_of(0)
Console.write("\\{e}")
`,
		"graph_no_edges",
		"-1",
	);

	batch.test(
		"multiple outgoing edges traversed in reverse order",
		`
var Graph<int> g = Graph<int>()
g.add_node(0)
g.add_node(10)
g.add_node(20)
g.add_edge(0, 1)
g.add_edge(0, 2)
var int sum = 0
var int e = g.edges_of(0)
while e != -1 {
  var int target = g.edge_target(e)
  sum = sum + g.at(target)
  e = g.next_edge(e)
}
Console.write("\\{sum}")
`,
		"graph_multi_edges",
		"30",
	);
});

describe("Graph<T> adjacency traversal", () => {
	batch.test(
		"walk adjacency list summing values",
		`
var Graph<int> g = Graph<int>()
g.add_node(1)
g.add_node(2)
g.add_node(3)
g.add_edge(0, 1)
g.add_edge(0, 2)
g.add_edge(1, 2)
var int total = 0
var int e = g.edges_of(0)
while e != -1 {
  var int target = g.edge_target(e)
  total = total + g.at(target)
  e = g.next_edge(e)
}
Console.write("\\{total}")
`,
		"graph_walk",
		"5",
	);

	batch.test(
		"node with multiple edges to different nodes",
		`
var Graph<int> g = Graph<int>()
g.add_node(0)
g.add_node(100)
g.add_node(200)
g.add_node(300)
g.add_edge(0, 1)
g.add_edge(0, 2)
g.add_edge(0, 3)
var int sum = 0
var int e = g.edges_of(0)
while e != -1 {
  var int target = g.edge_target(e)
  sum = sum + g.at(target)
  e = g.next_edge(e)
}
Console.write("\\{sum}")
`,
		"graph_three_edges",
		"600",
	);

	batch.test(
		"disconnected nodes have no edges",
		`
var Graph<int> g = Graph<int>()
g.add_node(1)
g.add_node(2)
g.add_node(3)
var int e0 = g.edges_of(0)
var int e1 = g.edges_of(1)
var int e2 = g.edges_of(2)
Console.write("\\{e0} \\{e1} \\{e2}")
`,
		"graph_disconnected",
		"-1 -1 -1",
	);

	batch.test(
		"chain of edges via node-by-node traversal",
		`
var Graph<int> g = Graph<int>()
g.add_node(1)
g.add_node(2)
g.add_node(3)
g.add_edge(0, 1)
g.add_edge(1, 2)
var int sum = 0
var int e = g.edges_of(0)
while e != -1 {
  var int t = g.edge_target(e)
  sum = sum + g.at(t)
  var int e2 = g.edges_of(t)
  while e2 != -1 {
    var int t2 = g.edge_target(e2)
    sum = sum + g.at(t2)
    e2 = g.next_edge(e2)
  }
  e = g.next_edge(e)
}
Console.write("\\{sum}")
`,
		"graph_chain",
		"5",
	);
});

describe("Graph<struct> (size-aware primitives)", () => {
	batch.test(
		"store and retrieve multi-word struct node values",
		`
struct Point {
  var int x
  var int y
}

var Graph<Point> g = Graph<Point>()
g.add_node(Point(1, 2))
g.add_node(Point(3, 4))
g.add_node(Point(5, 6))
g.add_edge(0, 1)
g.add_edge(0, 2)
var int sum_x = 0
var int sum_y = 0
var int e = g.edges_of(0)
while e != -1 {
  var int target = g.edge_target(e)
  var Point p = g.at(target)
  sum_x = sum_x + p.x
  sum_y = sum_y + p.y
  e = g.next_edge(e)
}
Console.write("\\{sum_x} \\{sum_y}")
`,
		"graph_struct",
		"8 10",
	);
});

test("following a link from a node or edge that doesn't exist panics", () => {
	const reads: [string, string][] = [
		["Graph", "edges_of(9)"],
		["Graph", "edge_target(9)"],
		["Graph", "next_edge(9)"],
		["Tree", "left(9)"],
		["Tree", "right(9)"],
		["Tree", "parent_of(9)"],
		["LinkedList", "next_at(9)"],
		["LinkedList", "previous_at(9)"],
	];
	for (const [type, read] of reads) {
		const parsed = parse_raw(`import System
pub func main = () {
	const xs = ${type}<int>()
	Console.write("\\{xs.${read}}")
}
`);
		expect(parsed.errors).toEqual([]);
		expect(build(parsed.root, { arch: "c", audit: false }).code).toContain("index out of range");
	}
});
