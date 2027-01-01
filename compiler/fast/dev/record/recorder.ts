import fs from "node:fs";
import path from "node:path";

import { expect, test } from "vite-plus/test";

const folder = path.resolve("compiler/fast/build/recorded");
fs.mkdirSync(folder, { recursive: true });

interface Said {
	code?: string;
	line?: number;
	message: string;
}
let last = "";

function record(what: Record<string, unknown>): void {
	const { testPath, currentTestName } = expect.getState();
	const file = path.relative(process.cwd(), testPath ?? "");
	fs.appendFileSync(
		path.join(folder, `${process.pid}.jsonl`),
		`${JSON.stringify({ file, title: currentTestName, ...what })}\n`,
	);
}

const whole = (input: string, raw: boolean | undefined) =>
	raw ? input : `import System\n\npub func main = () {\n${input.replace(/^\n+|\s+$/g, "")}\n}\n`;

// (Everything has to give the same back as the real one.)
export function parsed<T extends (...args: any[]) => any>(parse: T): T {
	return ((...args: any[]) => {
		const result = parse(...args);
		const [source, library, , options] = args;
		if (library && typeof source === "string" && expect.getState().currentTestName) {
			last = source;
			const said = (list: Said[] | undefined) =>
				(list ?? []).map(({ code, line, message }) => ({ code, line, message }));
			record({
				kind: "parse",
				source,
				options: { ...options, reserved_type_names: undefined },
				errors: said(result.errors),
				warnings: said(result.warnings),
			});
		}
		return result;
	}) as T;
}

export function output_batch(_key: string) {
	return {
		test(
			title: string,
			input: string,
			name: string,
			expected: string,
			options: Record<string, unknown> = {},
		) {
			test(title, () => {
				record({
					kind: "output",
					source: whole(input, options.raw as boolean),
					name,
					expected,
					options,
				});
			});
		},
	};
}

export async function build_and_check_output(
	input: string,
	name: string,
	expected: string,
	raw?: boolean,
	options: object = {},
) {
	record({ kind: "output", source: whole(input, raw), name, expected, options });
}

export async function run_cached(
	name: string,
	input: string,
	expected: string,
	options: { raw?: boolean },
) {
	record({ kind: "output", source: whole(input, options.raw), name, expected, options });
}

export async function check_output(
	name: string,
	_built: unknown,
	expected: string,
	options: object = {},
) {
	record({
		kind: "output",
		source: last,
		name,
		expected,
		options: { ...options, system_fn_names: undefined },
	});
}

export async function run_snippet_cases(
	_name: string,
	cases: { name: string; source: string; expected: string }[],
	options: object,
) {
	for (const { name, source, expected } of cases) {
		record({ kind: "output", source: whole(source, false), name, label: name, expected, options });
	}
}
