// smoke.mjs NOMEN: start the built extension with a stand-in for VS Code, and do what it asks with the CLI at NOMEN (a command):
// the language server answers, and a file runs and is audited. (`node esbuild.mjs` first.)
import { execSync, spawn } from "node:child_process";
import fs from "node:fs";
import Module, { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";

const executable = process.argv[2] ?? "nomen";
const folder = fs.mkdtempSync(path.join(os.tmpdir(), "nomen-extension-"));
const file = path.join(folder, "program.nm");
fs.writeFileSync(
	file,
	'import System\n\npub func main = () {\n\tConsole.write_line("hello from it")\n}\n',
);

const commands = {};
const sent = [];
const document = {
	languageId: "nomen",
	uri: { fsPath: file, toString: () => `file://${file}` },
	save: async () => true,
};
const nothing = { dispose() {} };
const vscode = {
	commands: { registerCommand: (name, run) => ((commands[name] = run), nothing) },
	window: {
		activeTextEditor: { document },
		onDidCloseTerminal: () => nothing,
		createTerminal: () => ({ show() {}, sendText: (text) => sent.push(text) }),
		showErrorMessage: (text) => check("no error message", false, text),
	},
	workspace: {
		textDocuments: [document],
		onDidChangeConfiguration: () => nothing,
		createFileSystemWatcher: () => nothing,
		getWorkspaceFolder: () => undefined,
		getConfiguration: () => ({ get: (key) => (key === "executable" ? executable : undefined) }),
	},
	Uri: { file: (fsPath) => ({ fsPath }), parse: (text) => ({ toString: () => text }) },
	EventEmitter: class {},
};
// (Whatever else the client's library wants of it when it is loaded.)
const any = (known) =>
	new Proxy(known, {
		get: (it, key) => (key in it || typeof key === "symbol" ? it[key] : class {}),
	});
const load = Module._load;
Module._load = (name, ...rest) => (name === "vscode" ? any(vscode) : load(name, ...rest));

let bad = 0;
function check(what, is_good, said = "") {
	console.log(`${is_good ? "ok  " : "BAD "} ${what}${is_good ? "" : `: ${said}`}`);
	if (!is_good) bad++;
}

const source = fs.readFileSync(new URL("dist/extension.js", import.meta.url), "utf8");
// (The client itself needs a real editor: only what it is asked to start is tried.)
let asked;
const made = new Module("extension");
made.filename = new URL("dist/extension.js", import.meta.url).pathname;
made.paths = [];
globalThis.__client = class {
	constructor(_, __, server) {
		asked = server;
	}
	async start() {}
	async stop() {}
};
made.require = createRequire(import.meta.url);
made._compile(
	source.replace(/new import_node\d*\.LanguageClient\(/, "new globalThis.__client("),
	made.filename,
);
await made.exports.activate({ subscriptions: [] });

const answer = await new Promise((done) => {
	const server = spawn(asked.command, { shell: true, stdio: ["pipe", "pipe", "ignore"] });
	const body = JSON.stringify({
		jsonrpc: "2.0",
		id: 1,
		method: "initialize",
		params: { capabilities: {} },
	});
	let said = "";
	server.stdout.on("data", (part) => {
		said += part;
		if (said.includes('"capabilities"')) (server.kill(), done(said));
	});
	server.on("close", () => done(said));
	server.stdin.write(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
});
for (const one of [
	"completionProvider",
	"documentFormattingProvider",
	"codeLensProvider",
	"hoverProvider",
])
	check(`the server has ${one}`, answer.includes(one), answer);

await commands["nomen.run"](document.uri);
await commands["nomen.audit"](`file://${file}`);
for (const command of sent) {
	let said;
	try {
		said = execSync(`${command} 2>&1`, { encoding: "utf8", cwd: folder });
	} catch (error) {
		said = `${error.stdout}`;
	}
	check(command.replace(executable, "nomen"), said.includes("hello from it"), said);
}
check("two commands", sent.length === 2, sent.join("\n"));
fs.rmSync(folder, { recursive: true });
process.exit(bad ? 1 : 0);
