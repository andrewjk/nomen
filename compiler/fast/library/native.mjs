// native.mjs: the library's functions that are only written in C (TLS, public keys, hidden input), as C that the
// runtime is compiled with, declarations of it, and Nomen bodies that call it.
import fs from "node:fs";
import path from "node:path";

const wanted = { "Net/Tls": /./, "Crypto/CryptoOs": /^p256$/, ConsoleOs: /^read_hidden_line$/ };

/** The index after the brace that closes the one before `at`, in Nomen or C. */
function close(text, at) {
	let depth = 1;
	while (depth) {
		const c = text[at];
		if (c === '"' || c === "'") {
			at++;
			while (text[at] !== c) at += text[at] === "\\" ? 2 : 1;
		} else if (c === "/" && text[at + 1] === "/") at = text.indexOf("\n", at);
		else if (c === "/" && text[at + 1] === "*") at = text.indexOf("*/", at) + 1;
		else if (c === "{") depth++;
		else if (c === "}") depth--;
		at++;
	}
	return at;
}

/** Leave out what is for other systems. */
function for_one(body, platform) {
	const mark = '#if META.platform == "macos" {';
	let at;
	while ((at = body.indexOf(mark)) >= 0) {
		const from = at + mark.length;
		const end = close(body, from);
		const other = /^\s*else \{/.exec(body.slice(end));
		const then = other ? end + other[0].length : end;
		const last = other ? close(body, then) : end;
		const kept = platform === "macos" ? body.slice(from, end - 1) : body.slice(then, last - 1);
		body = body.slice(0, at) + kept + body.slice(last);
	}
	return body;
}

const c_types = { int: "long long", uint64: "unsigned long long", bool: "long long" };

export default function natives(core, platform = "macos") {
	let c = "";
	let foreign = "";
	const bodies = {};
	for (const [file, names] of Object.entries(wanted)) {
		const text = fs.readFileSync(path.join(core, `System/${file}.nm`), "utf8");
		for (const m of text.matchAll(/^\tinternal func (\w+) = \(([^)]*)\) \{/gm)) {
			const [head, name, params] = m;
			const from = m.index + head.length;
			const body = text.slice(from, close(text, from) - 1);
			if (!body.includes("#raw(") || !names.test(name)) continue;
			let inside = "";
			for (const raw of for_one(body, platform).matchAll(/#raw\("c"(, "file")?\) \{/g)) {
				const all = for_one(body, platform);
				const start = raw.index + raw[0].length;
				const code = all.slice(start, close(all, start) - 1);
				if (raw[1]) c += `${code}\n`;
				else inside = code;
			}
			const label = `fast_c_${file.replace(/.*\//, "")}_${name}`;
			let result = "";
			const [given, taken, passed, made] = [[], [], [], []];
			for (const param of params
				.split(",")
				.map((it) => it.trim())
				.filter(Boolean)) {
				const [type, what] = param.replace(/\b(mv|view|internal) /g, "").split(" ");
				if (type === "out") result = what;
				else if (type === "string") {
					given.push(`char *${what}_ptr, long long ${what}_len`);
					made.push(`nomen_string ${what} = { ${what}_ptr, ${what}_len };`);
					taken.push(`string ${what}`, `int ${what}_length`);
					passed.push(what, `${what}.length`);
				} else {
					given.push(`${c_types[type]} ${what}`);
					taken.push(`${type} ${what}`);
					passed.push(what);
				}
			}
			const inner = `static ${result === "string" ? "nomen_string" : result ? c_types[result] : "void"} ${label}_`;
			c += `${inner}(${given.join(", ") || "void"}) {\n${made.join("\n")}\n${inside}\n}\n`;
			const values = given.flatMap((it) => it.split(", ").map((part) => /\w+$/.exec(part)[0]));
			const call = `${label}_(${values.join(", ")})`;
			if (result === "string") {
				c += `void ${label}(${[...given, "nomen_string *to"].join(", ")}) { *to = ${call}; }\n`;
				foreign += `foreign func ${label} = (${[...taken, "uint64 to"].join(", ")})\n`;
				bodies[`${file} ${name}`] =
					`\t\tconst to = fast_malloc(16)\n\t\t${label}(${[...passed, "to"].join(", ")})\n\t\treturn fast_take_text(to)`;
			} else {
				const type = result ? c_types[result] : "void";
				c += `${type} ${label}(${given.join(", ") || "void"}) { ${result ? "return " : ""}${call}; }\n`;
				const out = result === "bool" ? "int" : result;
				foreign += `foreign func ${label} = (${[...taken, ...(out ? [`out ${out}`] : [])].join(", ")})\n`;
				const made_call = `${label}(${passed.join(", ")})`;
				bodies[`${file} ${name}`] =
					`\t\t${result ? "return " : ""}${made_call}${result === "bool" ? " != 0" : ""}`;
			}
		}
	}
	return { c, foreign, bodies };
}
