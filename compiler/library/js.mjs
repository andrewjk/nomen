// js.mjs TO: see js.sh.
import fs from "node:fs";

const to = process.argv[2];
const wasm = fs.readFileSync(`${to}/js_runtime.wasm`);
const source = fs.readFileSync(new URL("runtime_js.mjs", import.meta.url), "utf8");
const [, program] = source.split("// ---- The program\n");
fs.writeFileSync(
	`${to}/js_runtime.mjs`,
	`const RUNTIME = "${wasm.toString("base64")}";\n${program}`,
);
const names = [];
for (const { name, kind } of WebAssembly.Module.exports(new WebAssembly.Module(wasm))) {
	if (kind === "function")
		names.push(
			`${/^(fast_(start|detach|async|race|channel|select|atomic|main|catch)|__nomen)/.test(name) ? "t" : "c"}:${name}`,
		);
}
const [, host] = /^const host = \{\n([^]*?)^\};/m.exec(program);
// (What gives more than fits in a Number gives a BigInt.)
const gives_big = ["clock_gettime_nsec_np"];
for (const [, name] of host.matchAll(/^\t(\w+)(?=[(:,])/gm)) {
	names.push(`${gives_big.includes(name) ? "J" : "j"}:${name}`);
}
fs.writeFileSync(`${to}/js_names.txt`, ` ${names.join(" ")} `);
