import { test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";

// `for x of f(Pick.one)`: the call's hoisted enum argument landed inside the
// C loop's list-temp initializer (`struct Array_int* _list_6 = Pick _param_0
// = Pick_one;`). The loop now binds an array-returning call to a hidden
// declaration first, which hoists the argument ahead of it.
test("for-of over a call with an enum case argument", async () => {
	await build_and_check_output(
		`
import System

enum Pick {
	case one
	case two
}

func nums = (Pick p, out int[]) {
	const a = match p {
		case .one -> [1, 2]
		case .two -> [3]
	}
	return a
}

pub func main = () {
	for x of nums(Pick.one) {
		Console.write("\\{x} ")
	}
	for x of nums(Pick.two) {
		Console.write("\\{x} ")
	}
}
`,
		"for_of_call_enum_arg",
		"1 2 3 ",
		true,
	);
});
