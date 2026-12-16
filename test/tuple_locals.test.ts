import { describe } from "vite-plus/test";

import { output_batch } from "./output_batch";

const batch = output_batch("tuple_locals");

// A tuple local that holds strings and is stored into after its declaration
// (`res = pair(1)`, `res = mv v` in a match arm, `res = if …`), or that a
// branch yields into (`const x = match …`), owns every string field: each
// store copies what its value doesn't hand over and frees what it displaces
// (build_common/tuple_join_copies.ts).

const program = `import System

func pair = (int n, out [int, string]) {
	return [n, "x" + n.to_string()]
}

func calls = (out string) {
	var res = [0, ""]
	res = pair(1)
	res = pair(2)
	return res._1
}

func returned = (out [int, string]) {
	var res = [0, ""]
	res = pair(3)
	return res
}

func literals = (int n, out string) {
	var res = pair(4)
	res = [1, "lit"]
	const s = "y" + n.to_string()
	res = [2, s.copy()]
	res = [3, "z" + n.to_string()]
	var t = [9, "t" + n.to_string()]
	res = mv t
	const u = [8, "u"]
	res = mv u
	return res._1
}

func conditional = (bool c, out string) {
	var res = [0, "start"]
	if c {
		res = pair(5)
	}
	return res._1
}

func branch_rhs = (bool c, out string) {
	var res = pair(6)
	res = if c -> pair(7) else -> [0, "else"]
	return res._1
}

pub func main = () {
	Console.write_line(calls())
	Console.write_line(returned()._1)
	Console.write_line(literals(5))
	Console.write_line(conditional(true))
	Console.write_line(conditional(false))
	Console.write_line(branch_rhs(true))
	Console.write_line(branch_rhs(false))
	async {
		var t = Thread(pair(9)).start()
		const x = match t.result() {
			case .ok(v) -> v
			case .fail(e) -> [0, "f"]
		}
		Console.write_line(x._1)
		var t4 = Thread(pair(11)).start()
		const r = t4.result()
		const y = match r {
			case .ok(v) -> v
			case .fail(e) -> [0, "g"]
		}
		Console.write_line(y._1)
		var t2 = Thread(pair(8)).start()
		var res = [0, "none"]
		match t2.result() {
			case .ok(v) -> res = mv v
			case .fail(e) -> Console.write_line("fail")
		}
		Console.write_line(res._1)
		var t3 = Thread(pair(10)).start()
		var res3 = [0, "none"]
		const r3 = t3.result()
		match r3 {
			case .ok(v) -> res3 = mv v
			case .fail(e) -> Console.write_line("fail")
		}
		Console.write_line(res3._1)
	}
}
`;

const expected = "x2\nx3\nu\nx5\nstart\nx7\nelse\nx9\nx11\nx8\nx10\n";

describe("tuple locals", () => {
	batch.test(
		"stores into a tuple local free what they displace",
		program,
		"tuple_locals",
		expected,
		{
			raw: true,
		},
	);
	// Without the audit runtime, whose free tolerates a literal's bytes.
	batch.test(
		"stores into a tuple local free what they displace (system allocator)",
		program,
		"tuple_locals_plain",
		expected,
		{ raw: true, audit: false },
	);
});
