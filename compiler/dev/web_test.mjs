// web_test.mjs: what `dev/web.sh` made, used by Node as a page would: does it compile, and say what is wrong?
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const web = path.join(import.meta.dirname, "../build/web");

if (process.argv[2] === "one") {
	// (A worker of a page has no `process`, and fetches what is beside it.)
	const source = process.argv[3];
	const show = console.log;
	Object.defineProperty(globalThis, "process", { value: undefined });
	globalThis.fetch = async (url) => new Response(fs.readFileSync(url));
	globalThis.postMessage = (answer) => show(JSON.stringify(answer));
	await import(`${web}/worker.mjs`);
	await globalThis.onmessage({ data: { source } });
} else {
	const programs = [
		['Console.write_line("hi")', "hi\n"],
		[
			'func f = (int n, out int) => n * n\npub func main = () {\n\tConsole.write_line("\\{f(3)}")\n}',
			"9\n",
		],
		[
			'import System::Text\nconst rows = Csv.parse("a,b") !! List<List<string>>()\nConsole.write_line("\\{rows.length}")',
			"1\n",
		],
		[
			'const xs = List<int>()\nConsole.write_line("\\{xs.at(3)}")',
			"2:29 parameter_constraint_not_satisfied",
		],
		['var x = 3\nConsole.write_line("\\{x}")', "3\n1:5 variable_never_changed"],
	];
	let bad = 0;
	for (const [source, want] of programs) {
		const from = performance.now();
		const said = execFileSync(process.execPath, [import.meta.filename, "one", source], {
			encoding: "utf8",
		});
		const { js, errors, warnings } = JSON.parse(said);
		const ms = Math.round(performance.now() - from);
		let got = "";
		if (js) {
			fs.writeFileSync(`${web}/made.mjs`, js);
			got = execFileSync(process.execPath, [`${web}/made.mjs`], { encoding: "utf8" });
			fs.rmSync(`${web}/made.mjs`);
		}
		got += [...errors, ...warnings].map((it) => `${it.line}:${it.column} ${it.code}`).join("\n");
		const is_good = got === want;
		if (!is_good) bad++;
		console.log(
			`${is_good ? "ok" : `NOT OK: ${JSON.stringify(got)}, not ${JSON.stringify(want)}`} ${ms} ms`,
		);
	}
	process.exit(bad ? 1 : 0);
}
