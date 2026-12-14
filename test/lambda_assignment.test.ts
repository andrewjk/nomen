import { describe, test } from "vite-plus/test";

import { output_batch } from "./output_batch";

const batch = output_batch("lambda_assignment");

describe("lambda assignment to func variables", () => {
	batch.test(
		"slot form: lambda assigned over null default",
		`
var func? (out int) f = null
f = () => 6
if f != null {
	Console.write(f().to_string())
}
`,
		"lambda_assign_null_slot",
		"6",
	);

	batch.test(
		"slot form: lambda assigned over named function",
		`
func five = (out int) {
	return 5
}
var func (out int) f = five
Console.write(f().to_string())
f = () => 6
Console.write(f().to_string())
`,
		"lambda_assign_named_slot",
		"56",
	);

	batch.test(
		"repeated lambda assignment to the same slot",
		`
var func? (out int) f = null
f = () => 1
Console.write(f().to_string())
f = () => 2
Console.write(f().to_string())
`,
		"lambda_assign_repeated",
		"12",
	);

	batch.test(
		"field target: lambda assigned to a func field",
		`
mv struct Box {
	var func? (out int) cb = null
}
var Box b = Box()
b.cb = () => 7
if b.cb != null {
	Console.write(b.cb().to_string())
}
`,
		"lambda_assign_class_field",
		"7",
	);

	batch.test(
		"params slot reassigned from named to lambda (control)",
		`
func twice = (int x, out int) {
	return x * 2
}
var func (int, out int) g = twice
Console.write(g(3).to_string())
g = (x) => x * 3
Console.write(g(3).to_string())
`,
		"lambda_assign_params_control",
		"69",
	);
});
