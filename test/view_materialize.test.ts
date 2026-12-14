import path from "node:path";

import { describe, test, expect } from "vite-plus/test";

import { get_library } from "../src/lib";
import parse from "../src/parse";
import { output_batch } from "./output_batch";

const batch = output_batch("view_materialize");

const lib = get_library(path.resolve(import.meta.dirname, "../core"));

// Regression tests for the aarch64 view-materialization miscompile
// (NOMEN_TODO 2026-08-22, since fixed):
//  (a) a named `view string` local returned as owned via `.to_string()`:
//      the shared string-return analysis mis-classified the materialization
//      as a borrow, so the function's literal `return ""` branch skipped the
//      boundary strdup while the caller freed every result — SIGABRT at
//      scope-destroy (freeing rodata);
//  (b) an inline `text.slice(...).to_string()` chain resolved to the
//      `string_to_string` identity (`mov x0, x19`), handing consumers the raw
//      slice pointer — not NUL-terminated at len — so strlen-based readers
//      ran past the slice and produced wrong contents.
// Both shapes run on the C and aarch64 backends; a non-zero exit (SIGABRT)
// or a LEAK report fails the test.

function errors(src: string) {
	return parse(src, lib).errors.map((e) => `${e.message}`);
}

describe("view materialization (runtime, both backends)", () => {
	{
		const input = `
import System

func extract = (string text, int start: start >= 0 && start <= text.length, int end: end >= start && end <= text.length, out string) {
	if end == start {
		return ""
	}
	const view string v = text.slice(start, end)
	return v.to_string()
}

pub func main = () {
	var string text = "alpha bravo charlie delta"
	const string a = extract(text, 0, 5)
	const string empty = extract(text, 3, 3)
	const string b = extract(text, 6, 11)
	Console.write("[\\{a}][\\{empty}][\\{b}]")
}
`;
		batch.test(
			"named view returned as owned alongside a literal branch",
			input,
			"view_mat_owned_return",
			"[alpha][][bravo]",
			{ raw: true },
		);
		test("named view returned as owned alongside a literal branch (checks)", () => {
			expect(errors(input)).toEqual([]);
		});
	}

	{
		const input = `
import System

pub func main = () {
	var string text = "alpha bravo charlie delta"
	var int n = 0
	while n < 4 {
		if n == 0 {
			var string part = text.slice(0, 5).to_string()
			Console.write("[\\{part}]")
		}
		if n == 1 {
			var string part = text.slice(6, 11).to_string()
			Console.write("[\\{part}]")
		}
		if n == 2 {
			var string part = text.slice(12, 19).to_string()
			Console.write("[\\{part}]")
		}
		if n == 3 {
			var string part = text.slice(20, 25).to_string()
			Console.write("[\\{part}]")
		}
		n = n + 1
	}
}
`;
		batch.test(
			"inline slice to_string chain in a loop",
			input,
			"view_mat_inline_loop",
			"[alpha][bravo][charlie][delta]",
			{ raw: true },
		);
		test("inline slice to_string chain in a loop (checks)", () => {
			expect(errors(input)).toEqual([]);
		});
	}

	{
		const input = `
import System

pub func main = () {
	var string text = "alpha"
	var char c = text.slice(1, 4).at(0)
	Console.write(c.to_string())
}
`;
		batch.test("at on an inline slice", input, "view_mat_inline_at", "l", { raw: true });
		test("at on an inline slice (checks)", () => {
			expect(errors(input)).toEqual([]);
		});
	}

	{
		const input = `
import System

pub func main = () {
	var string text = "alpha bravo"
	var string joined = text.slice(0, 5).to_string() + "-" + text.slice(6, 11).to_string()
	Console.write("\\{joined}")
}
`;
		batch.test("materialized slices as concat operands", input, "view_mat_concat", "alpha-bravo", {
			raw: true,
		});
		test("materialized slices as concat operands (checks)", () => {
			expect(errors(input)).toEqual([]);
		});
	}

	{
		const input = `
import System

func materialize = (view string v, out string) {
	return v.to_string()
}

pub func main = () {
	var string text = "charlie"
	const string s = materialize(text.slice(0, 7))
	Console.write("[\\{s}]")
}
`;
		batch.test("view param materialized and returned", input, "view_mat_param", "[charlie]", {
			raw: true,
		});
		test("view param materialized and returned (checks)", () => {
			expect(errors(input)).toEqual([]);
		});
	}
});
