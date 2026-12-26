import fs from "node:fs";
import path from "node:path";

import { afterEach, beforeEach, expect, test } from "vitest";

import {
	built_key,
	forget_program,
	load_outputs,
	program_key,
	save_outputs,
	save_program,
} from "./program_cache";

const folder = path.resolve("test", "out", `_program_cache_${process.pid}`);

beforeEach(() => fs.mkdirSync(folder, { recursive: true }));
afterEach(() => fs.rmSync(folder, { recursive: true, force: true }));

test("the key follows every part, and which part it is", () => {
	const key = program_key(["clang x", "code", "headers"]);
	expect(program_key(["clang x", "code", "headers"])).toBe(key);
	expect(program_key(["clang -O3 x", "code", "headers"])).not.toBe(key);
	expect(program_key(["clang x", "code2", "headers"])).not.toBe(key);
	expect(program_key(["clang x", "codeh", "eaders"])).not.toBe(key);
	expect(program_key(["clang x", "code", undefined])).not.toBe(
		program_key(["clang x", "code", ""]),
	);
});

test("outputs belong to the program that printed them", () => {
	save_program(folder, "one");
	save_outputs(folder, "one", new Map([[3, "three\n"]]));
	expect(built_key(folder)).toBe("one");
	expect(load_outputs(folder, "one").get(3)).toBe("three\n");
	expect(load_outputs(folder, "two").size).toBe(0);
});

test("an interrupted build leaves nothing to reuse", () => {
	save_program(folder, "one");
	save_outputs(folder, "one", new Map([[0, "ok"]]));
	forget_program(folder);
	expect(built_key(folder)).toBeUndefined();
	expect(load_outputs(folder, "one").size).toBe(0);
});

test("NOMEN_TEST_RERUN ignores saved outputs", () => {
	save_outputs(folder, "one", new Map([[0, "ok"]]));
	process.env.NOMEN_TEST_RERUN = "1";
	try {
		expect(load_outputs(folder, "one").size).toBe(0);
	} finally {
		delete process.env.NOMEN_TEST_RERUN;
	}
});
