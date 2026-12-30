import { output_batch } from "./output_batch.ts";

// `if send(mv text) == 0`: C recorded the move inside the branch, so a path that
// skipped the branch freed `text` again. The harness counts the frees.

const batch = output_batch("move_in_condition");

function run(name: string, helpers: string, body: string, expected: string): void {
	batch.test(
		name,
		`import System\n${helpers}\npub func main = () {\n${body}\n}\n`,
		"move_in_condition_" + name.replaceAll(/\W+/g, "_"),
		expected,
		{ raw: true, js: true },
	);
}

run(
	"if, switch and match",
	`func give = (mv string s, out string) {
	return "\\{s}!"
}

func in_if = (int n, string target, out bool) {
	const saved = "text \\{n}"
	if give(mv saved) != target {
		return false
	}
	return true
}

func in_if_plain = (int n, out int) {
	const saved = "text \\{n}"
	if give(mv saved).length > 100 {
		return 1
	}
	return 2
}

func in_else = (int n, string target, out int) {
	const saved = "text \\{n}"
	var out_value = 0
	if give(mv saved) == target {
		out_value = 1
	} else {
		out_value = 2
	}
	return out_value
}

func in_switch = (int n, string target, out int) {
	const saved = "text \\{n}"
	switch {
		case n == 100 {
			return 3
		}
		case give(mv saved) == target {
			return 1
		}
	}
	return 2
}

func in_and = (int n, string target, out int) {
	const saved = "text \\{n}"
	if n > 1 && give(mv saved) == target {
		return 1
	}
	return 2
}

func in_match = (int n, out int) {
	const saved = "text \\{n}"
	const r = match give(mv saved) {
		case "text 1!" -> 1
		case _ -> 2
	}
	return r
}

func in_if_expr = (int n, string target, out int) {
	const saved = "text \\{n}"
	return if give(mv saved) == target -> 1 else -> 2
}`,
	`	for i of 0..3 {
		Console.write_line("\\{in_if(i, "text 1!")} \\{in_if_plain(i)} \\{in_else(i, "text 1!")} \\{in_switch(i, "text 1!")} \\{in_and(i, "text 1!")} \\{in_match(i)} \\{in_if_expr(i, "text 1!")}")
	}`,
	`false 2 2 2 2 2 2
true 2 1 1 2 1 1
false 2 2 2 2 2 2
`,
);

run(
	"operands that may not run",
	`mv struct Box2 {
	pub mv items = List<int>()
}

func total = (mv Box2 b, out int) {
	return b.items.length
}

struct Taker {
	pub var n = 0

	pub func take = (ref self, mv string s, out int) {
		self.n += 1
		return s.length
	}
}

func or_value = (int n, out bool) {
	const saved = "text \\{n}"
	var t = Taker()
	const r = n > 1 || t.take(mv saved) == 100
	return r
}

func and_method = (int n, out int) {
	const saved = "text \\{n}"
	var t = Taker()
	if n > 0 && t.take(mv saved) == 6 && n < 2 {
		return 1
	}
	return t.n + 5
}

func boxed = (int n, out int) {
	var b = Box2()
	b.items.push(n)
	if n > 0 && total(mv b) == 1 {
		return 1
	}
	return 0
}

func boxed_not = (int n, out int) {
	var b = Box2()
	b.items.push(n)
	if total(mv b) == 2 {
		return 1
	}
	return 0
}

func looped = (int n, out int) {
	var saved = "text \\{n}"
	var t = Taker()
	while t.take(mv saved) < 8 {
		saved = "text \\{n} \\{t.n}"
	}
	return t.n
}`,
	`	for i of 0..3 {
		Console.write_line("\\{or_value(i)} \\{and_method(i)} \\{boxed(i)} \\{boxed_not(i)} \\{looped(i)}")
	}`,
	`false 5 0 0 2
false 1 1 0 2
true 6 1 0 2
`,
);

run(
	"matched values",
	`enum Kind {
	case short
	case long
}

enum Found {
	case none
	case some(int at)
}

func kind_of = (mv string s, out Kind) {
	return if s.length > 6 -> Kind.long else -> Kind.short
}

func find = (mv string s, out Found) {
	if s.length > 6 {
		return Found.some(s.length)
	}
	return Found.none
}

func size = (mv string s, out int) {
	return s.length
}

func by_kind = (int n, out int) {
	const saved = "text \\{n}"
	match kind_of(mv saved) {
		case Kind.short {
			return 1
		}
		case Kind.long {
			return 2
		}
	}
}

func by_kind_after = (int n, out int) {
	const saved = "text \\{n}"
	var r = 0
	match kind_of(mv saved) {
		case Kind.short {
			r = 1
		}
		case Kind.long {
			r = 2
		}
	}
	return r
}

func by_found = (int n, out int) {
	const saved = "text \\{n}"
	var r = 0
	match find(mv saved) {
		case Found.none {
			r = 1
		}
		case Found.some(at) {
			r = at
		}
	}
	return r
}

func by_size = (int n, out int) {
	const saved = "text \\{n}"
	return match size(mv saved) {
		case 6 -> 60
		case _ -> 70
	}
}`,
	`	for i of 8..11 {
		Console.write_line("\\{by_kind(i)} \\{by_kind_after(i)} \\{by_found(i)} \\{by_size(i)}")
	}`,
	`1 1 1 60
1 1 1 60
2 2 7 70
`,
);
