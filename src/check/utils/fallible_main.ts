import add_error from "../../add_error.ts";
import { SCALAR_TYPES } from "../../built_in_types.ts";
import type BaseNode from "../../nodes/BaseNode.ts";
import type EnumNode from "../../nodes/EnumNode.ts";
import type FunctionNode from "../../nodes/FunctionNode.ts";
import type RootNode from "../../nodes/RootNode.ts";
import type StructNode from "../../nodes/StructNode.ts";
import type Type from "../../nodes/Type.ts";
import type CheckStatus from "../CheckStatus.ts";
import { parse_functions } from "./enum_methods.ts";

/** The name the program's own `main` gets when it can fail. */
const BODY_NAME = "main__body";

/** The library function that prints the error and ends the program (MainError.nm). */
export const REPORT_MAIN_ERROR = "report_main_error";

/**
 * A `main` that can fail (`pub func main = (out ! E)`) becomes an ordinary
 * function, and a generated `main` calls it:
 *
 *   pub func main = (Init init) {
 *       match main__body(init) {
 *           case .ok {}
 *           case .fail(err) { report_main_error(main_error__E(err)) }
 *       }
 *   }
 *
 * so the backends only ever see an entry point that returns nothing. It runs
 * before anything is checked, on the types the source declares: the error
 * types of a file-scope `main` are file-scope declarations too.
 */
export function lower_fallible_main(root: RootNode, status: CheckStatus): void {
	const main = root.statements.find(
		(s) => s.node_type === "func" && (s as FunctionNode).name === "main" && !is_library(s),
	) as FunctionNode | undefined;
	if (!main?.has_body) return;
	if (main.return_type.name && !main.unit_result) {
		add_error(
			status,
			"main_returns_value",
			`'main' has no caller to take its value — return only an error (\`out ! E\`), and end with \`Process.exit(code)\` for another exit status`,
			main.return_type_start ?? main.start,
		);
		return;
	}
	if (!main.returns_result) return;
	const has_reporter = root.statements.some(
		(s) =>
			s.node_type === "func" && (s as FunctionNode).name === REPORT_MAIN_ERROR && is_library(s),
	);
	// (Without the library there is no result type either, which is reported.)
	if (!has_reporter) return;

	const texts = new Map<string, string>();
	const anonymous = main.return_type.type_args?.[0];
	const anonymous_cases =
		anonymous?.name === "anon_enum" && !anonymous.is_composed_error_set
			? anonymous.enum_cases
			: undefined;
	const members = main.result_error_types ?? [];
	const report = (text: string) => `{ ${REPORT_MAIN_ERROR}(${text}) }`;
	const report_member = (type: Type, value: string) => {
		const text = enum_text(type.name, root, texts);
		return report(text ? `${text}(${value})` : `"${type.name}"`);
	};
	let fail_body: string;
	if (anonymous_cases) {
		const arms = anonymous_cases.map((c) => {
			const payloads = c.types.map((type, i) => ({ name: `value${i}`, type, unnamed: true }));
			return case_arm("", c.name, payloads, report, root, texts);
		});
		fail_body = `{\n\tmatch err {\n${arms.join("\n")}\n\t}\n}`;
	} else if (members.length === 1) {
		fail_body = report_member(members[0], "err");
	} else {
		const arms = members.map((type) => `\t\tcase .${type.name}(e) ${report_member(type, "e")}`);
		fail_body = `{\n\tmatch err {\n${arms.join("\n")}\n\t}\n}`;
	}

	const params = main.params.map((p) => `${p.is_moved ? "mv " : ""}${p.type.name} ${p.name}`);
	const args = main.params.map((p) => `${p.is_moved ? "mv " : ""}${p.name}`);
	// The generated functions carry no namespace, so they reach the library's
	// own reporter and the program's types alike.
	const entry = parse_functions(
		`pub func main = (${params.join(", ")}) {\n\tmatch ${BODY_NAME}(${args.join(", ")}) {\n\t\tcase .ok {}\n\t\tcase .fail(err) ${fail_body}\n\t}\n}\n`,
		main.start,
	)[0];
	entry.is_derived = true;

	main.name = BODY_NAME;
	main.is_main_body = true;
	const generated: FunctionNode[] = [];
	for (const source of texts.values()) {
		for (const func of parse_functions(source, main.start)) {
			func.is_derived = true;
			generated.push(func);
		}
	}
	root.statements.splice(root.statements.indexOf(main) + 1, 0, ...generated, entry);
}

interface Payload {
	name: string;
	type: Type;
	/** The payload of an anonymous error set's case has no name to print. */
	unnamed?: boolean;
}

/** The arm for one case, with `body` around the expression for its text. */
function case_arm(
	shown_enum: string,
	name: string,
	payloads: Payload[],
	body: (text: string) => string,
	root: RootNode,
	texts: Map<string, string>,
): string {
	const fields = payloads.flatMap((p) => {
		const text = payload_text(p, root, texts);
		return text ? [p.unnamed ? text : `${p.name}=${text}`] : [];
	});
	const names = payloads.length ? `(${payloads.map((p) => p.name).join(", ")})` : "";
	const shown = fields.length ? `(${fields.join(", ")})` : "";
	return `\t\tcase .${name}${names} ${body(`"${shown_enum}.${name}${shown}"`)}`;
}

/** An interpolation of a case's payload, or undefined for a type with no text. */
function payload_text(
	payload: Payload,
	root: RootNode,
	texts: Map<string, string>,
): string | undefined {
	const { name, type } = payload;
	if (!type.name || type.is_array || type.is_nullable || type.type_args?.length) return undefined;
	if (type.name === "string" || SCALAR_TYPES.includes(type.name)) return `\\{${name}}`;
	const struct = named(root, "struct", type.name) as StructNode | undefined;
	if (struct) return has_text(struct) ? `\\{${name}}` : undefined;
	const func = enum_text(type.name, root, texts);
	return func ? `\\{${func}(${name})}` : undefined;
}

/** The name of the function that gives an enum's text, generated once. */
function enum_text(
	name: string | undefined,
	root: RootNode,
	texts: Map<string, string>,
): string | undefined {
	const node = name ? (named(root, "enum", name) as EnumNode | undefined) : undefined;
	// (Generated cases aren't known until the enum is checked.)
	if (!node || node.type_params.length || node.member_pragmas?.length) return undefined;
	const func = `main_error__${node.name}`;
	if (texts.has(node.name)) return func;
	texts.set(node.name, "");
	const header = `func ${func} = (${node.name} _self, out string) {\n`;
	if (has_text(node)) {
		texts.set(node.name, `${header}\treturn _self.to_string()\n}\n`);
		return func;
	}
	const arms = node.cases.map((c) =>
		case_arm(node.name, c.name, c.params, (text) => `-> ${text}`, root, texts),
	);
	texts.set(node.name, `${header}\treturn match _self {\n${arms.join("\n")}\n\t}\n}\n`);
	return func;
}

/** Whether a type says how to print itself. */
function has_text(node: EnumNode | StructNode): boolean {
	return node.traits.includes("Stringable") || node.functions.some((f) => f.name === "to_string");
}

function named(root: RootNode, kind: "enum" | "struct", name: string): BaseNode | undefined {
	return root.statements.find(
		(s) => s.node_type === kind && (s as EnumNode | StructNode).name === name,
	);
}

function is_library(node: BaseNode): boolean {
	return (node as { is_library?: boolean }).is_library === true;
}
