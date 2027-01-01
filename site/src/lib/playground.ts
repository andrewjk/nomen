/**
 * Compiling a program in the page, and running one: the compiler is WebAssembly in a worker of its own
 * (`/compiler/worker.mjs`, made by `compiler/fast/dev/web.sh`), so nothing is sent to the server.
 */

export interface Diagnostic {
	message: string;
	line: number;
	column: number;
}

export interface Compiled {
	ok: boolean;
	/** A module that runs the program. */
	js: string;
	/** How many lines the program's file has before the source's. */
	above: number;
	errors: Diagnostic[];
	warnings: Diagnostic[];
}

/** A loop that writes would fill the page's memory. */
const MAX_OUTPUT = 1_000_000;

// A worker compiles once. The next one is started early, so that it is ready.
let next: Worker | undefined;
const start = (): Worker => new Worker("/compiler/worker.mjs", { type: "module" });

/** Gets the compiler ready: it is over a megabyte the first time. */
export function prepare(): void {
	next ??= start();
}

export function compile(source: string): Promise<Compiled> {
	const worker = next ?? start();
	next = undefined;
	return new Promise<Compiled>((resolve, reject) => {
		worker.onmessage = (event: MessageEvent<Compiled>) => resolve(event.data);
		worker.onerror = (event) => reject(new Error(event.message || "The compiler didn't load"));
		worker.postMessage({ source });
	}).finally(() => {
		worker.terminate();
		prepare();
	});
}

export interface Listener {
	/** More of what the program wrote. */
	output: (text: string) => void;
	/** How the program ended, if that was badly. */
	error: (text: string) => void;
	/** The program has ended, and its worker is gone. */
	done: () => void;
}

/** Runs a compiled program in a worker of its own. Gives what stops it. */
export function run_program({ js, above }: Compiled, to: Listener): () => void {
	const program = `globalThis.__nomen_write = (fd, bytes) => self.postMessage({ fd, bytes: bytes.slice() });
${js}
ended.then((code) => self.postMessage({ code }));
`;
	const url = URL.createObjectURL(new Blob([program], { type: "text/javascript" }));
	const worker = new Worker(url, { type: "module" });
	const stop = (): void => {
		worker.terminate();
		URL.revokeObjectURL(url);
	};
	// (A character can be split over two writes.)
	const decoders = [new TextDecoder(), new TextDecoder()];
	let said = "";
	let written = 0;
	worker.onmessage = ({ data }: MessageEvent) => {
		if (data.bytes) {
			const text = decoders[data.fd - 1].decode(data.bytes, { stream: true });
			if (data.fd === 1) to.output(text);
			else said += text;
			written += text.length;
			if (written > MAX_OUTPUT) {
				stop();
				to.error(`Stopped after ${MAX_OUTPUT} characters of output`);
				to.done();
			}
			return;
		}
		stop();
		const text = said
			.replace(/\/app\/main\.nm:(\d+)/g, (_, line: string) => `line ${Number(line) - above}`)
			.replaceAll("/target/", "")
			.trim();
		if (text) to.error(text);
		else if (data.code) to.error(`The program ended with ${data.code}`);
		to.done();
	};
	worker.onerror = (event) => {
		stop();
		to.error(event.message || "The program crashed");
		to.done();
	};
	return stop;
}
