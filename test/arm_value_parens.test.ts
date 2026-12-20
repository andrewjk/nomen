import { output_batch } from "./output_batch.ts";

const batch = output_batch("arm_value_parens");

const options = { raw: true, js: true };

// An arm's value is a whole expression: one that starts with parentheses
// doesn't end at the closing one.
batch.test(
	"an arm's value can start with parentheses",
	`import System

func say = (int n, out int) {
	Console.write("\\{n} ")
	return n
}
enum Shape {
	case dot
	case sq(int w)
}
func if_arm = (int n, out int) {
	return if n == 1 -> (n + 5) * 2 else -> (n + 3) * 4
}
func switch_arm = (int n, out int) {
	return switch {
		case n == 1 -> (n + 5) * 2
		case _ -> (n + 3) * 4
	}
}
func match_arm = (Shape s, out int) {
	return match s {
		case .dot -> (1 + 2) * 3
		case .sq(w) -> (w + 1) * (w + 1)
	}
}
func whole = (int n, out int) {
	return if n == 1 -> (n + 5) else -> ((n + 3))
}
func chained = (int n, out string) {
	return if n == 1 -> (n + 5).to_string() else -> "no"
}
pub func main = () {
	Console.write("\\{if_arm(1)} \\{if_arm(2)}\\n")
	Console.write("\\{switch_arm(1)} \\{switch_arm(2)}\\n")
	Console.write("\\{match_arm(.dot)} \\{match_arm(.sq(2))}\\n")
	Console.write("\\{whole(1)} \\{whole(2)} \\{chained(1)}\\n")
}
`,
	"arm_value_parens_arms",
	"12 20\n12 20\n9 9\n6 5 6\n",
	options,
);

batch.test(
	"an arm's value can start with a parenthesized branch",
	`import System

func say = (int n, out int) {
	Console.write("\\{n} ")
	return n
}
func word = (int n, out string) {
	return "w" + say(n).to_string()
}
func same = (string a, string b, out bool) {
	return a == b
}
func f = (int n, out int) {
	const s = if n == 1 -> 1 else -> (if same(word(n), "w2") -> 2 else -> 3) + 1
	return s
}
func h = (int n, out int) {
	return (if same(word(n), "w2") -> 2 else -> 3) + 1
}
func k = (int n, out int) {
	const s = if n < 3 -> 10 * (if same(word(n), "w2") -> say(7) else -> 3) else -> (if n > 3 -> 1 else -> 2) + (if n > 4 -> 10 else -> say(20))
	return s
}
pub func main = () {
	Console.write("\\{f(1)} \\{f(2)} \\{f(3)}\\n")
	Console.write("\\{h(2)} \\{h(3)}\\n")
	Console.write("\\{k(1)} \\{k(2)} \\{k(3)} \\{k(4)} \\{k(5)}\\n")
}
`,
	"arm_value_parens_branch",
	"2 3 1 3 4\n2 3 3 4\n1 2 7 20 20 30 70 22 21 11\n",
	options,
);
