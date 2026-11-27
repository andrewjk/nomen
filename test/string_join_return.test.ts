import { test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";

test("an all-literal string join bound and returned is copied out once", async () => {
	// Every branch yields a literal, so the join variable holds rodata: the
	// return must hand the caller an owned copy (the caller frees it).
	const input = `
func label = (int n, out string) {
	const label = if n == 0 -> "zero" else -> "x"
	return label
}

func kind = (int n, out string) {
	const kind = match n {
		case 0 -> "none"
		case 1 -> "one"
		case _ -> "many"
	}
	return kind
}

func mixed = (int n, out string) {
	const text = if n == 0 -> "zero" else -> "n\\{n}"
	return text
}

Console.write_line(label(0) + " " + label(1))
Console.write_line(kind(0) + " " + kind(1) + " " + kind(5))
Console.write_line(mixed(0) + " " + mixed(7))
`;
	await build_and_check_output(
		input,
		"join_literal_return",
		"zero x\nnone one many\nzero n7\n",
		false,
		{
			audit: true,
		},
	);
});
