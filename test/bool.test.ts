import { describe, test } from "vite-plus/test";

import { output_batch } from "./output_batch";

const batch = output_batch("bool");

describe("bool build", () => {
	batch.test(
		"const bool true in if",
		`
const bool flag = true
var int result = 0
if flag {
	result = 1
}
Console.write("\\{result}")
`,
		"bool_const_true",
		"1",
	);

	batch.test(
		"const bool false in if",
		`
const bool flag = false
var int result = 0
if flag {
	result = 1
}
Console.write("\\{result}")
`,
		"bool_const_false",
		"0",
	);

	batch.test(
		"comparison result stored in const bool",
		`
const int x = 5
const bool flag = x > 3
var int result = 0
if flag {
	result = 1
}
Console.write("\\{result}")
`,
		"bool_cmp_stored",
		"1",
	);

	batch.test(
		"comparison false stored in const bool",
		`
const int x = 2
const bool flag = x > 3
var int result = 0
if flag {
	result = 1
}
Console.write("\\{result}")
`,
		"bool_cmp_false_stored",
		"0",
	);

	batch.test(
		"bool passed to function",
		`
func check = (bool flag, out int) {
	if flag {
		return 1
	}
	return 0
}

const bool flag = true
const result = check(flag)
Console.write("\\{result}")
`,
		"bool_func_param",
		"1",
	);

	batch.test(
		"bool from comparison in function return",
		`
func is_positive = (int x, out bool) {
	return x > 0
}

const bool result = is_positive(5)
var int output = 0
if result {
	output = 1
}
Console.write("\\{output}")
`,
		"bool_func_return",
		"1",
	);

	batch.test(
		"negated bool",
		`
const bool flag = true
var int result = 0
if !flag {
	result = 1
}
Console.write("\\{result}")
`,
		"bool_negated",
		"0",
	);

	batch.test(
		"negated function call result (if !f(...))",
		`
func is_even = (int n, out bool) {
	return n % 2 == 0
}
var int result = 0
if !is_even(3) {
	result = 1
}
Console.write("\\{result}")
`,
		"bool_negated_call",
		"1",
	);

	batch.test(
		"negated method call result",
		`
mv struct Box {
	var bool on

	func get = (self, out bool) {
		return self.on
	}
}
const Box b = Box(true)
var int result = 0
if !b.get() {
	result = 1
}
Console.write("\\{result}")
`,
		"bool_negated_method",
		"0",
	);

	batch.test(
		"negated field access",
		`
mv struct Box {
	var bool on
}
const Box b = Box(false)
var int result = 0
if !b.on {
	result = 1
}
Console.write("\\{result}")
`,
		"bool_negated_field",
		"1",
	);

	batch.test(
		"bool equality comparison",
		`
const bool a = true
const bool b = true
var int result = 0
if a == b {
	result = 1
}
Console.write("\\{result}")
`,
		"bool_equality",
		"1",
	);
});
