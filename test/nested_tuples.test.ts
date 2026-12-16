import { describe } from "vite-plus/test";

import { output_batch } from "./output_batch";

const batch = output_batch("nested_tuples");

// A tuple nested in another (`[[int, string], string]`) owns its strings path
// by path (`_0._1`): returned literals copy what they don't own, calls and
// method results hand everything over, destructured bindings, stores, joins
// and channels follow (build_common/tuple_join_copies.ts, tuple_string_paths).

const shapes = `import System

func f = (int n, out [[int, string], string]) {
	return [[n, "a" + n.to_string()], "b" + n.to_string()]
}

func g = (out [[int, string], string]) {
	return [[1, "lit"], "lit2"]
}

func h = (int n, out [[int, string], string]) {
	const inner = [n, "h" + n.to_string()]
	return [mv inner, "k"]
}

func reassigned = (out string) {
	var v = f(3)
	v = f(4)
	v = [[5, "five"], "x"]
	return v._0._1 + v._1
}

pub func main = () {
	const [p, w] = f(1)
	Console.write_line("\\{p._1} \\{w}")
	const r = f(2)
	Console.write_line("\\{r._0._1} \\{r._1}")
	const q = g()
	Console.write_line("\\{q._0._1} \\{q._1}")
	const k = h(6)
	Console.write_line("\\{k._0._1} \\{k._1}")
	Console.write_line(reassigned())
	const lit = [[7, "seven"], "s"]
	Console.write_line("\\{lit._0._1} \\{lit._1}")
	async {
		var both = Task.all(Thread(f(8)).start(), Thread(f(9)).start())
		const [a, b] = both.result() !! [[[0, ""], ""], [[0, ""], ""]]
		Console.write_line("\\{a._0._1} \\{b._1}")
		var t = Thread(f(10)).start()
		const x = match t.result() {
			case .ok(v) -> v
			case .fail(e) -> [[0, "f"], "g"]
		}
		Console.write_line("\\{x._0._1} \\{x._1}")
		var t2 = Thread(f(11)).start()
		const y = t2.result() !! [[0, "f"], "g"]
		Console.write_line("\\{y._0._1} \\{y._1}")
		const t3 = Thread(f(12)).start()
	}
}
`;

const shapes_out = "a1 b1\na2 b2\nlit lit2\nh6 k\nfivex\nseven s\na8 b9\na10 b10\na11 b11\n";

const channel = `import System

func f = (int n, out [[int, string], string]) {
	return [[n, "a" + n.to_string()], "b" + n.to_string()]
}

pub func main = () {
	var ch = Channel<[[int, string], string]>(4)
	ch.send(f(1))
	ch.send([[2, "lit"], "two"])
	ch.send(f(3))
	ch.close()
	const a = ch.receive() !! [[0, ""], ""]
	const [p, w] = ch.receive() !! [[0, ""], ""]
	Console.write_line("\\{a._0._1} \\{a._1} \\{p._1} \\{w}")
}
`;

describe("nested tuples", () => {
	batch.test("nested tuples own their inner strings", shapes, "nested_tuples", shapes_out, {
		raw: true,
	});
	// Without the audit runtime, whose free tolerates freed and literal bytes.
	batch.test(
		"nested tuples own their inner strings (system allocator)",
		shapes,
		"nested_tuples_plain",
		shapes_out,
		{ raw: true, audit: false },
	);
	batch.test("a channel of nested tuples", channel, "nested_tuples_channel", "a1 b1 lit two\n", {
		raw: true,
	});
});
