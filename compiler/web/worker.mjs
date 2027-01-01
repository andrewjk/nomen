// The compiler in a page: a module worker for one compile. It gets `{ source }` and posts `{ ok, js, above, errors, warnings }`.
// `js` is a module that runs the program in another worker, and `above` how many lines its `/app/main.nm` has before the source's. What it needs (`compiler.mjs`, `library.json`) is beside it, and is
// fetched at once: start the next worker early, so that it is ready.
import { make_files } from "./files.mjs";

const here = new URL(".", import.meta.url);
const ready = Promise.all([
	fetch(new URL("library.json", here)).then((answer) => answer.json()),
	// (For the browser's cache: the compiler starts as soon as it is imported.)
	fetch(new URL("compiler.mjs", here)).then((answer) => answer.arrayBuffer()),
]);

/** What a program without a `main` or imports is put in. Positions are moved back by as many lines. */
function whole_program(source) {
	// (Blanked rather than taken out, so that positions stay as they are.)
	const imports = source.match(/^\s*import\b.*$/gm) ?? [];
	const body = source.replace(/^(\s*)import\b.*$/gm, (line) => " ".repeat(line.length));
	const has_main = /^\s*(?:(?:pub|internal)\s+)*func\s+main\b/m.test(body);
	const first = ["import System", ...imports.map((line) => line.trim())].join("; ");
	return has_main
		? { text: `${first.replaceAll("; ", "\n")}\n${body}`, above: imports.length + 1 }
		: {
				text: `${first.replaceAll("; ", "\n")}\npub func main = () {\n${body}\n}\n`,
				above: imports.length + 2,
			};
}

async function compile(source) {
	const [library] = await ready;
	const { text, above } = whole_program(source);
	const files = make_files({ ...library, "/app/main.nm": text });
	const decoder = new TextDecoder();
	let said = "";
	globalThis.__nomen_files = files;
	globalThis.__nomen_args =
		"/nomen build --arch js --json --no-debug --in /app/main.nm --out /app/out.mjs".split(" ");
	globalThis.__nomen_write = (fd, bytes) => {
		if (fd === 1) said += decoder.decode(bytes, { stream: true });
	};
	const { ended } = await import(new URL("compiler.mjs", here).href);
	await ended;
	const { diagnostics } = JSON.parse(said.slice(said.indexOf("{")));
	const of_kind = (kind) =>
		diagnostics
			.filter((one) => one.severity === kind)
			.map(({ message, code, line, column }) => ({
				message,
				code,
				line: Math.max(1, (line ?? 0) - above),
				column: column ?? 1,
			}));
	const made = files.files.get("/app/out.mjs");
	const errors = of_kind("error");
	return {
		ok: !errors.length && !!made,
		js: made && !errors.length ? decoder.decode(made) : "",
		above,
		errors,
		warnings: of_kind("warning"),
	};
}

globalThis.onmessage = async ({ data }) => {
	try {
		globalThis.postMessage(await compile(data.source));
	} catch (error) {
		const message = `The compiler failed: ${error?.message ?? error}`;
		globalThis.postMessage({
			ok: false,
			js: "",
			above: 0,
			errors: [{ message, line: 1, column: 1 }],
			warnings: [],
		});
	}
};
