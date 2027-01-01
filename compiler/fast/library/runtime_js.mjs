/* global HEAP, PROGRAM, RUNTIME, TABLE, TASKS */
// What only JavaScript can do for a program: files, processes, clocks, numbers as text, and letting tasks wait. The
// rest is in runtime_js.c. The compiler puts what is below after the program (src/wasm.nm). It gets numbers, also for
// where something is in memory. `host` has what the program and runtime_js.c call.
// ---- The program
const node = globalThis.process?.versions?.node ? globalThis.process : null;
// (A page can give files of its own, and arguments: what `node:fs` has, as far as the program needs it.)
const fs = node?.getBuiltinModule("node:fs") ?? globalThis.__nomen_files;
const coder = new TextEncoder();
const decoder = new TextDecoder();
const bytes_of = (base64) =>
	node ? Buffer.from(base64, "base64") : Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
// (A page may not wait in any other way.)
const can_wait = (TASKS || !node) && typeof WebAssembly.Suspending === "function";

let memory, r;
let held = null;
/** The memory: (again, once it has grown). */
function view() {
	if (!held || held.buffer !== memory.buffer) held = new DataView(memory.buffer);
	return held;
}
const bytes = (at, count) => new Uint8Array(memory.buffer, at, count);
function text_at(at) {
	const all = new Uint8Array(memory.buffer);
	return decoder.decode(all.subarray(at, all.indexOf(0, at)));
}
/** Text for the program, with a zero after it. */
function new_text(text) {
	const made = coder.encode(text);
	const at = Number(r.malloc(BigInt(made.length + 1)));
	bytes(at, made.length + 1).set(made);
	view().setUint8(at + made.length, 0);
	return at;
}

// Errors, by the numbers that macOS has for them.
const ERRORS = {
	EPERM: 1,
	ENOENT: 2,
	ESRCH: 3,
	EINTR: 4,
	EIO: 5,
	E2BIG: 7,
	EBADF: 9,
	ECHILD: 10,
	ENOMEM: 12,
	EACCES: 13,
	EEXIST: 17,
	EXDEV: 18,
	ENOTDIR: 20,
	EISDIR: 21,
	EINVAL: 22,
	EMFILE: 24,
	ENOSPC: 28,
	EROFS: 30,
	EPIPE: 32,
	EAGAIN: 35,
	ENOTSUP: 45,
	ENAMETOOLONG: 63,
	ELOOP: 62,
	ENOTEMPTY: 66,
	ENOSYS: 78,
};
/** Do something with files: what it gives, or an error as a number below zero. */
function attempt(does) {
	if (!fs) return -ERRORS.ENOSYS;
	try {
		return does() ?? 0;
	} catch (error) {
		return -(ERRORS[error.code] ?? 5);
	}
}
/** The same for what sets `errno`, and gives -1. */
function checked(does) {
	const got = attempt(does);
	if (got >= 0) return got;
	view().setInt32(Number(r.__error()), -got, true);
	return -1;
}

class Stop {
	constructor(code) {
		this.code = code;
	}
}
function stop(code) {
	if (node) node.exit(code);
	throw new Stop(code);
}
let shown = ["", "", ""];
function write_bytes(number, from) {
	const fd = own_fd(number);
	if (!node && fd < 3) {
		// (A page can take what is printed as it comes. The console gets it by line.)
		if (globalThis.__nomen_write) return globalThis.__nomen_write(fd, from.slice());
		const lines = (shown[fd] + decoder.decode(from)).split("\n");
		shown[fd] = lines.pop();
		for (const line of lines) (fd === 2 ? console.error : console.log)(line);
		return;
	}
	for (let at = 0; at < from.length;) {
		try {
			at += fs.writeSync(fd, from, at);
		} catch (error) {
			if (error.code !== "EAGAIN") throw error;
			sleep(1);
		}
	}
}
function sleep(ms) {
	try {
		Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
	} catch {
		// (Not allowed in a page.)
		for (const until = performance.now() + ms; performance.now() < until;);
	}
}

// ---- Numbers as text

/** |value| as a fraction of whole numbers. */
function fraction(value) {
	const bits = new DataView(new ArrayBuffer(8));
	bits.setFloat64(0, Math.abs(value));
	const all = bits.getBigUint64(0);
	const power = Number(all >> 52n);
	const digits = (all & 0xfffffffffffffn) | (power ? 1n << 52n : 0n);
	const up = (power || 1) - 1075;
	return up >= 0 ? [digits << BigInt(up), 1n] : [digits, 1n << BigInt(-up)];
}
/** The nearest whole number, or the even one of two. */
function nearest(over, under) {
	const whole = over / under;
	const rest = (over - whole * under) * 2n;
	return rest > under || (rest === under && whole & 1n) ? whole + 1n : whole;
}
function fixed(value, places) {
	const [over, under] = fraction(value);
	const all = `${nearest(over * 10n ** BigInt(places), under)}`.padStart(places + 1, "0");
	return places ? `${all.slice(0, -places)}.${all.slice(-places)}` : all;
}
function scientific(value, places) {
	if (value === 0) return [`0${places ? `.${"0".repeat(places)}` : ""}`, 0];
	const [over, under] = fraction(value);
	let power = Number(Math.abs(value).toExponential().split("e")[1]);
	const up = places - power;
	let digits = `${up >= 0 ? nearest(over * 10n ** BigInt(up), under) : nearest(over, under * 10n ** BigInt(-up))}`;
	if (digits.length > places + 1) {
		power++;
		digits = digits.slice(0, -1);
	}
	return [places ? `${digits[0]}.${digits.slice(1)}` : digits, power];
}
/** What `printf` does with a float. */
function format(spec, value) {
	const found = /^([^%]*)%([-+ 0#]*)(\d*)(?:\.(\d*))?l?([a-zA-Z])([^]*)$/.exec(spec);
	if (!found) return spec;
	const [, before, flags, width, precision, kind, after] = found;
	const low = kind.toLowerCase();
	const places = precision === undefined ? 6 : Number(precision);
	const with_power = ([digits, power]) =>
		`${digits}e${power < 0 ? "-" : "+"}${`${Math.abs(power)}`.padStart(2, "0")}`;
	let text;
	if (!Number.isFinite(value)) text = Number.isNaN(value) ? "nan" : "inf";
	else if (low === "f") text = fixed(value, places);
	else if (low === "e") text = with_power(scientific(value, places));
	else {
		const most = places || 1;
		const [digits, power] = scientific(value, most - 1);
		const plain = power >= -4 && power < most;
		let body = plain ? fixed(value, most - 1 - power) : digits;
		if (!flags.includes("#") && body.includes(".")) body = body.replace(/\.?0+$/, "");
		text = plain ? body : with_power([body, power]);
	}
	if (kind !== low) text = text.toUpperCase();
	const negative = value < 0 || Object.is(value, -0);
	const sign = negative ? "-" : flags.includes("+") ? "+" : flags.includes(" ") ? " " : "";
	const room = Number(width || 0) - sign.length;
	if (flags.includes("-")) text = (sign + text).padEnd(Number(width || 0));
	else if (flags.includes("0") && Number.isFinite(value)) text = sign + text.padStart(room, "0");
	else text = (sign + text).padStart(Number(width || 0));
	return before.replaceAll("%%", "%") + text + after.replaceAll("%%", "%");
}

// ---- Files and folders

const paths = new Map();
const places = new Map();
const locks = new Map();
const pipes = new Map();
const folders = new Map();
const AT_HERE = -2;
function open_path(path, flags, mode) {
	const c = fs.constants;
	let own = flags & 3;
	for (const [bit, is] of [
		[0x200, c.O_CREAT],
		[0x400, c.O_TRUNC],
		[8, c.O_APPEND],
		[0x800, c.O_EXCL],
		[0x100, c.O_NOFOLLOW],
		[0x100000, c.O_DIRECTORY],
	]) {
		if (flags & bit) own |= is ?? 0;
	}
	const fd = fs.openSync(path, own, mode);
	paths.set(fd, path);
	places.set(fd, 0);
	return fd;
}
/** Other numbers for a file: (Node has no `dup`). */
const same = new Map();
const own_fd = (fd) => same.get(fd) ?? fd;
const path_in = (fd, name) =>
	fd === AT_HERE || name.startsWith("/") ? name : `${paths.get(fd)}/${name}`;
function close_any(fd) {
	if (same.delete(fd)) return;
	if (pipes.has(fd)) {
		const end = pipes.get(fd);
		if (end.writes) end.pipe.writers--;
		pipes.delete(fd);
		return;
	}
	paths.delete(fd);
	places.delete(fd);
	for (const [path, by] of locks) if (by === fd) locks.delete(path);
	fs.closeSync(fd);
}
/** What C has for what there is to know of a file. */
function put_stat(to, s) {
	const v = view();
	bytes(to, 144).fill(0);
	v.setInt32(to, Number(s.dev), true);
	v.setUint16(to + 4, Number(s.mode), true);
	v.setUint16(to + 6, Number(s.nlink), true);
	v.setBigUint64(to + 8, s.ino, true);
	v.setUint32(to + 16, Number(s.uid), true);
	v.setUint32(to + 20, Number(s.gid), true);
	let at = to + 32;
	for (const ns of [s.atimeNs, s.mtimeNs, s.ctimeNs, s.birthtimeNs]) {
		v.setBigInt64(at, ns / 1000000000n, true);
		v.setBigInt64(at + 8, ns % 1000000000n, true);
		at += 16;
	}
	v.setBigInt64(to + 96, s.size, true);
	v.setBigInt64(to + 104, s.blocks, true);
	v.setInt32(to + 112, Number(s.blksize), true);
}
function open_folder(path) {
	const names = [".", "..", ...fs.readdirSync(path)];
	const at = Number(r.malloc(1056n));
	folders.set(at, { names, next: 0 });
	return at;
}

// ---- Processes
//
// JavaScript can only wait for a process that it starts and ends in one go. So it runs when something first reads
// what it prints or waits for it, and gets what was written to it until then.

const children = new Map();
const actions = new Map();
let next_id = 100000;
function find_program(name, where) {
	if (name.includes("/"))
		return (
			fs.accessSync(
				name.startsWith("/") || !where ? name : `${where}/${name}`,
				fs.constants.X_OK,
			) ?? name
		);
	for (const folder of (node.env.PATH ?? "/usr/bin:/bin").split(":")) {
		try {
			fs.accessSync(`${folder}/${name}`, fs.constants.X_OK);
			return `${folder}/${name}`;
		} catch {}
	}
	throw Object.assign(new Error(name), { code: "ENOENT" });
}
function run_child(child) {
	if (child.status !== null) return;
	child.status = 0;
	const input = child.ends[0]?.pipe;
	if (input)
		for (const other of children.values())
			if (other !== child && (other.ends[1]?.pipe === input || other.ends[2]?.pipe === input))
				run_child(other);
	const to = (i) => (child.ends[i]?.pipe ? "pipe" : (child.ends[i]?.fd ?? i));
	r.fflush(0n);
	const got = node
		.getBuiltinModule("node:child_process")
		.spawnSync(child.path, child.args.slice(1), {
			argv0: child.args[0],
			cwd: child.where,
			env: child.env,
			input: input ? Buffer.concat(input.parts.splice(0)) : undefined,
			stdio: [input ? "pipe" : to(0), to(1), to(2)],
			maxBuffer: Infinity,
		});
	for (const i of [1, 2])
		if (child.ends[i]?.pipe && got.output?.[i]?.length)
			child.ends[i].pipe.parts.push(got.output[i]);
	const signal = got.signal && node.getBuiltinModule("node:os").constants.signals[got.signal];
	child.status = signal ? signal : ((got.status ?? 127) & 255) << 8;
}
/** Run what writes to a pipe. */
function fill_pipe(pipe) {
	for (const child of children.values()) {
		if (child.status === null && (child.ends[1]?.pipe === pipe || child.ends[2]?.pipe === pipe))
			run_child(child);
	}
}
function read_pipe(pipe, to, count) {
	if (!pipe.parts.length) fill_pipe(pipe);
	let had = 0;
	while (had < count && pipe.parts.length) {
		const part = pipe.parts[0];
		const some = part.subarray(0, count - had);
		bytes(to + had, some.length).set(some);
		had += some.length;
		if (some.length === part.length) pipe.parts.shift();
		else pipe.parts[0] = part.subarray(some.length);
	}
	return had;
}
function read_fd(number, to, count, at) {
	const fd = own_fd(number);
	if (pipes.has(fd)) return read_pipe(pipes.get(fd).pipe, to, count);
	for (;;) {
		try {
			const is_file = at >= 0 || (paths.has(fd) && fs.fstatSync(fd).isFile());
			const from = at >= 0 ? at : is_file ? places.get(fd) : null;
			const n = fs.readSync(fd, bytes(to, count), 0, count, from);
			if (is_file) places.set(fd, from + n);
			return n;
		} catch (error) {
			if (error.code === "EOF") return 0;
			if (error.code !== "EAGAIN") throw error;
			sleep(5);
		}
	}
}

const own_env = new Map();
const warned = new Set();
const real_ms = () => performance.timeOrigin + performance.now();
function round(x) {
	const whole = Math.trunc(x);
	return Math.abs(x - whole) >= 0.5 ? whole + Math.sign(x) : whole;
}

// ---- Tasks
//
// One that waits is suspended until something wakes it or its time is over. If all of them wait, nothing ever will.

const parked = new Map();
/** How often Ctrl-C was pressed since it was last asked, or -1 if nobody asks. */
let interrupts = -1;
let stop_all;
let running = 1;
let timed = 0;
function look_for_end() {
	if (running > 0 || timed > 0) return;
	try {
		fail_now("fatal error: all tasks are asleep - deadlock! (waiting on a task)\n", 2);
	} catch (error) {
		stop_all(error);
	}
}
function fail_now(text, code) {
	r.fflush(0n);
	write_bytes(2, coder.encode(text));
	stop(code);
}
function wait_for(task, ms) {
	running--;
	return new Promise((done) => {
		const one = { done, timer: null, soon: null };
		const over = () => {
			parked.delete(task);
			timed--;
			running++;
			done(2);
		};
		parked.set(task, one);
		if (ms >= 0) {
			timed++;
			if (ms === 0 && globalThis.setImmediate) one.soon = setImmediate(over);
			else one.timer = setTimeout(over, Math.ceil(ms));
		} else if (running === 0) queueMicrotask(look_for_end);
	});
}
function wait_here(_, ms) {
	if (ms < 0)
		fail_now(
			"error: this waits for another task, which needs WebAssembly with Promise Integration (Node 25 or later)\n",
			1,
		);
	if (ms > 0) sleep(ms);
	return 2;
}

const host = {
	write_all(fd, from, count) {
		write_bytes(fd, bytes(from, count));
	},
	read_some(fd, to, count, at) {
		return attempt(() => read_fd(fd, to, count, at));
	},
	open_file(path, flags, mode) {
		return attempt(() => open_path(text_at(path), flags, mode));
	},
	close_file(fd) {
		return attempt(() => close_any(fd));
	},
	file_size(fd) {
		return attempt(() => fs.fstatSync(fd).size);
	},
	stop,
	fail(text, code) {
		write_bytes(2, coder.encode(text_at(text)));
		stop(code);
	},
	missing(name) {
		const text = text_at(name);
		if (warned.has(text)) return;
		warned.add(text);
		write_bytes(2, coder.encode(`js backend: skipping unavailable feature: ${text}\n`));
	},
	park: can_wait ? new WebAssembly.Suspending(wait_for) : wait_here,
	wake(task) {
		const one = parked.get(task);
		if (!one) return;
		parked.delete(task);
		if (one.timer !== null || one.soon !== null) timed--;
		if (one.timer !== null) clearTimeout(one.timer);
		if (one.soon !== null) clearImmediate(one.soon);
		running++;
		one.done(1);
	},
	begin(task) {
		if (!can_wait) return r.run_task(task);
		running++;
		Promise.resolve()
			.then(() => WebAssembly.promising(r.run_task)(task))
			.then(() => {
				running--;
				look_for_end();
			})
			.catch((error) => stop_all(error));
	},
	now_ms: real_ms,
	catch_interrupt() {
		if (interrupts < 0) node?.on("SIGINT", () => interrupts++);
		interrupts = Math.max(interrupts, 0);
	},
	take_interrupt() {
		const had = interrupts > 0 ? 1 : 0;
		if (had) interrupts = 0;
		return had;
	},

	acos: Math.acos,
	asin: Math.asin,
	atan: Math.atan,
	atan2: Math.atan2,
	cbrt: Math.cbrt,
	cos: Math.cos,
	exp: Math.exp,
	hypot: Math.hypot,
	log: Math.log,
	log10: Math.log10,
	log2: Math.log2,
	pow: Math.pow,
	sin: Math.sin,
	tan: Math.tan,
	sinh: Math.sinh,
	cosh: Math.cosh,
	tanh: Math.tanh,
	asinh: Math.asinh,
	acosh: Math.acosh,
	atanh: Math.atanh,
	expm1: Math.expm1,
	log1p: Math.log1p,
	fmod(a, b) {
		return a % b;
	},
	fmodf(a, b) {
		return a % b;
	},
	ldexp(value, power) {
		// (In steps, as 2 ** power may not be a float.)
		let rest = power;
		let made = value;
		for (; rest > 1000 && made; rest -= 1000) made *= 2 ** 1000;
		for (; rest < -1000 && made; rest += 1000) made *= 2 ** -1000;
		return made * 2 ** rest;
	},
	round,
	fmax(a, b) {
		return Number.isNaN(a) ? b : Number.isNaN(b) ? a : Math.max(a, b);
	},
	fmin(a, b) {
		return Number.isNaN(a) ? b : Number.isNaN(b) ? a : Math.min(a, b);
	},
	snprintf(to, size, spec, value) {
		const made = coder.encode(format(text_at(spec), value));
		if (size > 0) {
			const count = Math.min(size - 1, made.length);
			bytes(to, count).set(made.subarray(0, count));
			view().setUint8(to + count, 0);
		}
		return made.length;
	},
	strtod(from, end) {
		const text = text_at(from);
		const found =
			/^\s*([-+]?(?:\d+\.?\d*(?:[eE][-+]?\d+)?|\.\d+(?:[eE][-+]?\d+)?|inf(?:inity)?|nan))/i.exec(
				text,
			);
		if (end) view().setBigUint64(end, BigInt(from + (found ? found[0].length : 0)), true);
		if (!found) return 0;
		const word = found[1].toLowerCase();
		if (word.includes("n"))
			return word.includes("nan") ? NaN : word.startsWith("-") ? -Infinity : Infinity;
		return Number(word);
	},
	arc4random_buf(to, count) {
		for (let at = 0; at < count; at += 65536) {
			const some = new Uint8Array(Math.min(65536, count - at));
			crypto.getRandomValues(some);
			bytes(to + at, some.length).set(some);
		}
	},
	clock_gettime(clock, to) {
		const ms = clock === 0 ? real_ms() : performance.now() + 1000;
		const v = view();
		v.setBigInt64(to, BigInt(Math.floor(ms / 1000)), true);
		v.setBigInt64(to + 8, BigInt(Math.floor((ms % 1000) * 1e6)), true);
		return 0;
	},
	clock_gettime_nsec_np(clock) {
		const ms = clock === 0 ? real_ms() : performance.now() + 1000;
		return BigInt(Math.floor(ms)) * 1000000n + BigInt(Math.floor((ms % 1) * 1e6));
	},
	time(to) {
		const now = Math.floor(Date.now() / 1000);
		if (to) view().setBigInt64(to, BigInt(now), true);
		return now;
	},
	tzset() {},
	fast_c_ConsoleOs_read_hidden_line(_, count, to) {
		bytes(to, 16).fill(0);
	},
	fast_c_CryptoOs_p256(op, key, key_count, message, message_count, signature, signature_count, to) {
		// The key: the public point, and then for signing the private number.
		bytes(to, 16).fill(0);
		const crypto_ = node?.getBuiltinModule("node:crypto");
		if (!crypto_) return;
		const give = (made) => {
			const at = Number(r.malloc(BigInt(made.length + 1)));
			bytes(at, made.length).set(made);
			view().setUint8(at + made.length, 0);
			view().setBigUint64(to, BigInt(at), true);
			view().setBigUint64(to + 8, BigInt(made.length), true);
		};
		if (op === 2) return give(coder.encode("1"));
		if (key_count < 65) return;
		const part = (from, until) =>
			Buffer.from(bytes(key + from, until - from)).toString("base64url");
		const jwk = { kty: "EC", crv: "P-256", x: part(1, 33), y: part(33, 65) };
		const data = bytes(message, message_count).slice();
		try {
			if (op === 0) {
				const own = crypto_.createPrivateKey({
					key: { ...jwk, d: part(65, key_count) },
					format: "jwk",
				});
				give(crypto_.sign("sha256", data, own));
			} else if (
				crypto_.verify(
					"sha256",
					data,
					crypto_.createPublicKey({ key: jwk, format: "jwk" }),
					bytes(signature, signature_count).slice(),
				)
			) {
				give(coder.encode("1"));
			}
		} catch {}
	},
	localtime_r(from, to) {
		const when = new Date(Number(view().getBigInt64(from, true)) * 1000);
		const year = when.getFullYear();
		const noon = (month, day) => Date.UTC(year, month, day) / 86400000;
		const offset = -when.getTimezoneOffset();
		const winter = Math.min(
			-new Date(year, 0, 1).getTimezoneOffset(),
			-new Date(year, 6, 1).getTimezoneOffset(),
		);
		const v = view();
		bytes(to, 56).fill(0);
		[
			when.getSeconds(),
			when.getMinutes(),
			when.getHours(),
			when.getDate(),
			when.getMonth(),
			year - 1900,
			when.getDay(),
			noon(when.getMonth(), when.getDate()) - noon(0, 1),
			offset > winter ? 1 : 0,
		].forEach((x, i) => v.setInt32(to + i * 4, x, true));
		v.setBigInt64(to + 40, BigInt(offset * 60), true);
		return to;
	},

	getenv(name) {
		const key = text_at(name);
		const value = node?.env[key];
		if (value === undefined) return 0;
		if (own_env.get(key)?.value !== value) own_env.set(key, { value, at: new_text(value) });
		return own_env.get(key).at;
	},
	setenv(name, value, over) {
		const key = text_at(name);
		if (node && (over || node.env[key] === undefined)) node.env[key] = text_at(value);
		return 0;
	},
	unsetenv(name) {
		if (node) delete node.env[text_at(name)];
		return 0;
	},
	_NSGetEnviron() {
		const all = Object.entries(node?.env ?? {}).map(([name, value]) =>
			new_text(`${name}=${value}`),
		);
		const at = Number(r.malloc(BigInt(all.length * 8 + 16)));
		const v = view();
		v.setBigUint64(at, BigInt(at + 8), true);
		all.forEach((text, i) => v.setBigUint64(at + 8 + i * 8, BigInt(text), true));
		v.setBigUint64(at + 8 + all.length * 8, 0n, true);
		return at;
	},
	getpid() {
		return node?.pid ?? 1;
	},
	getppid() {
		return node?.ppid ?? 1;
	},
	isatty(fd) {
		return node?.getBuiltinModule("node:tty").isatty(fd) ? 1 : 0;
	},

	open(path, flags) {
		return checked(() => open_path(text_at(path), flags, 438));
	},
	openat(folder, name, flags) {
		return checked(() => open_path(path_in(folder, text_at(name)), flags, 438));
	},
	dup(fd) {
		same.set(next_id, own_fd(fd));
		return next_id++;
	},
	dup2(fd, to) {
		if (own_fd(fd) === to) same.delete(to);
		else same.set(to, own_fd(fd));
		return to;
	},
	close(fd) {
		return checked(() => close_any(fd));
	},
	read(fd, to, count) {
		return checked(() => read_fd(fd, to, count, -1));
	},
	write(fd, from, count) {
		return checked(() => {
			const end = pipes.get(own_fd(fd));
			if (end) end.pipe.parts.push(bytes(from, count).slice());
			else write_bytes(fd, bytes(from, count));
			return count;
		});
	},
	basename(path) {
		const parts = text_at(path).split("/").filter(Boolean);
		return new_text(parts.at(-1) ?? (text_at(path) ? "/" : "."));
	},
	dirname(path) {
		const [, folder] = /^(.*?)\/*[^/]*\/*$/.exec(text_at(path));
		return new_text(folder || (text_at(path).startsWith("/") ? "/" : "."));
	},
	remove(path) {
		return checked(() => {
			const name = text_at(path);
			if (fs.lstatSync(name).isDirectory()) fs.rmdirSync(name);
			else fs.unlinkSync(name);
		});
	},
	unlink(path) {
		return checked(() => fs.unlinkSync(text_at(path)));
	},
	creat(path, mode) {
		return checked(() => open_path(text_at(path), 0x601, mode));
	},
	realpath(path, to) {
		let made = "";
		if (checked(() => void (made = fs.realpathSync(text_at(path)))) < 0) return 0;
		if (!to) return new_text(made);
		const own = coder.encode(`${made}\0`);
		bytes(to, own.length).set(own);
		return to;
	},
	system(command) {
		const text = text_at(command);
		r.fflush(0n);
		const got = attempt(
			() =>
				node
					.getBuiltinModule("node:child_process")
					.spawnSync("/bin/sh", ["-c", text], { stdio: "inherit" }).status ?? 127,
		);
		return got < 0 ? -1 : got << 8;
	},
	CC_SHA256(from, count, to) {
		bytes(to, 32).set(
			node.getBuiltinModule("node:crypto").createHash("sha256").update(bytes(from, count)).digest(),
		);
		return to;
	},
	rename(from, to) {
		return checked(() => fs.renameSync(text_at(from), text_at(to)));
	},
	rmdir(path) {
		return checked(() => fs.rmdirSync(text_at(path)));
	},
	mkdir(path, mode) {
		return checked(() => {
			fs.mkdirSync(text_at(path), { mode });
		});
	},
	chmod(path, mode) {
		return checked(() => fs.chmodSync(text_at(path), mode));
	},
	fstat(fd, to) {
		return checked(() => put_stat(to, fs.fstatSync(fd, { bigint: true })));
	},
	fstatat(folder, name, to, flags) {
		return checked(() =>
			put_stat(
				to,
				(flags & 0x20 ? fs.lstatSync : fs.statSync)(path_in(folder, text_at(name)), {
					bigint: true,
				}),
			),
		);
	},
	unlinkat(folder, name, flags) {
		return checked(() =>
			(flags & 0x80 ? fs.rmdirSync : fs.unlinkSync)(path_in(folder, text_at(name))),
		);
	},
	opendir(path) {
		const got = checked(() => open_folder(text_at(path)));
		return got < 0 ? 0 : got;
	},
	fdopendir(fd) {
		const got = checked(() => open_folder(paths.get(fd)));
		if (got < 0) return 0;
		folders.get(got).fd = fd;
		return got;
	},
	readdir(at) {
		const folder = folders.get(at);
		if (folder.next === folder.names.length) return 0;
		const name = coder.encode(folder.names[folder.next++]);
		const v = view();
		bytes(at, 21).fill(0);
		v.setBigUint64(at, 1n, true);
		v.setUint16(at + 16, 1048, true);
		v.setUint16(at + 18, name.length, true);
		bytes(at + 21, name.length).set(name);
		v.setUint8(at + 21 + name.length, 0);
		return at;
	},
	closedir(at) {
		const folder = folders.get(at);
		folders.delete(at);
		r.free(BigInt(at));
		return folder.fd === undefined ? 0 : checked(() => close_any(folder.fd));
	},
	flock(fd, how) {
		return checked(() => {
			const path = fs.fstatSync(fd).ino;
			if (how & 8) {
				if (locks.get(path) === fd) locks.delete(path);
				return;
			}
			if (locks.has(path) && locks.get(path) !== fd)
				throw Object.assign(new Error(), { code: "EAGAIN" });
			locks.set(path, fd);
		});
	},
	fcntl() {
		return 0;
	},

	pipe(to) {
		return checked(() => {
			if (!node) throw Object.assign(new Error(), { code: "ENOSYS" });
			const pipe = { parts: [], writers: 1 };
			for (const writes of [false, true]) {
				pipes.set(next_id, { pipe, writes });
				view().setInt32(to + (writes ? 4 : 0), next_id++, true);
			}
		});
	},
	poll(at, count) {
		let ready = 0;
		for (let i = 0; i < count; i++) {
			const v = view();
			const end = pipes.get(v.getInt32(at + i * 8, true));
			const want = v.getInt16(at + i * 8 + 4, true);
			if (end && !end.writes && want & 1) fill_pipe(end.pipe);
			view().setInt16(at + i * 8 + 6, want & 5, true);
			if (want & 5) ready++;
		}
		return ready;
	},
	kqueue() {
		return next_id++;
	},
	kevent(_, changes, count, events, most) {
		// What is waited for: that a process ends, or that there is something to read.
		let found = 0;
		for (let i = 0; i < count && found < most; i++) {
			const from = changes + i * 32;
			const about = Number(view().getBigUint64(from, true));
			const kind = view().getInt16(from + 8, true);
			const child = children.get(about);
			if (kind === -5 && child) run_child(child);
			else if (kind === -1 && pipes.has(about)) fill_pipe(pipes.get(about).pipe);
			else if (kind !== -1 && kind !== -2) continue;
			const one = bytes(from, 32).slice();
			bytes(events + found++ * 32, 32).set(one);
		}
		return found;
	},
	posix_spawn_file_actions_init(at) {
		actions.set(at, []);
		return 0;
	},
	posix_spawn_file_actions_destroy(at) {
		actions.delete(at);
		return 0;
	},
	posix_spawn_file_actions_addclose() {
		return 0;
	},
	posix_spawn_file_actions_addinherit_np() {
		return 0;
	},
	posix_spawn_file_actions_adddup2(at, fd, target) {
		actions.get(at).push({ target, fd });
		return 0;
	},
	posix_spawn_file_actions_addopen(at, target, path, flags, mode) {
		actions.get(at).push({ target, path: text_at(path), flags, mode });
		return 0;
	},
	posix_spawn_file_actions_addchdir_np(at, path) {
		actions.get(at).where = text_at(path);
		return 0;
	},
	posix_spawnattr_init() {
		return 0;
	},
	posix_spawnattr_destroy() {
		return 0;
	},
	posix_spawnattr_setflags() {
		return 0;
	},
	posix_spawnattr_setsigdefault() {
		return 0;
	},
	posix_spawnattr_setsigmask() {
		return 0;
	},
	posix_spawnp(to, file, action, _, args, env) {
		if (!node) return ERRORS.ENOSYS;
		const list = (at) => {
			const all = [];
			for (let p = at; view().getBigUint64(p, true); p += 8)
				all.push(text_at(Number(view().getBigUint64(p, true))));
			return all;
		};
		return -attempt(() => {
			const does = actions.get(action) ?? [];
			const ends = {};
			if (does.where !== undefined && !fs.statSync(does.where).isDirectory())
				return -ERRORS.ENOTDIR;
			const path = find_program(text_at(file), does.where);
			for (const one of does) {
				if (one.path !== undefined)
					ends[one.target] = { fd: open_path(one.path, one.flags, one.mode) };
				else ends[one.target] = pipes.get(one.fd) ?? ends[one.fd] ?? { fd: one.fd };
			}
			const pairs = env
				? Object.fromEntries(
						list(env).map((x) => [x.slice(0, x.indexOf("=")), x.slice(x.indexOf("=") + 1)]),
					)
				: node.env;
			children.set(next_id, {
				path,
				args: list(args),
				env: pairs,
				where: does.where,
				ends,
				status: null,
			});
			view().setInt32(to, next_id++, true);
		});
	},
	waitpid(pid, to, how) {
		const child = children.get(pid);
		if (!child) {
			view().setInt32(Number(r.__error()), ERRORS.ECHILD, true);
			return -1;
		}
		if (how & 1 && child.status === null) return 0;
		run_child(child);
		if (to) view().setInt32(to, child.status, true);
		children.delete(pid);
		return pid;
	},
	kill(pid, signal) {
		const child = children.get(pid);
		if (child) {
			if (child.status === null && signal) child.status = signal;
			return 0;
		}
		return checked(() => void node.kill(pid, signal));
	},
};

/** What to end with after an error. */
function end_badly(error) {
	if (error instanceof Stop) return error.code;
	const text = `${error?.message}`;
	let code = 139;
	if (error instanceof RangeError || /call stack/.test(text)) {
		write_bytes(2, coder.encode("error: stack overflow\n"));
		code = 134;
	} else if (/unreachable/.test(text)) code = 133;
	else write_bytes(2, coder.encode(`${error?.stack ?? error}\n`));
	if (node) node.exit(code);
	return code;
}

async function begin() {
	// (A page may only compile a large module by waiting for it.)
	const compile = async (text) =>
		node ? new WebAssembly.Module(bytes_of(text)) : WebAssembly.compile(bytes_of(text));
	try {
		return await start(await compile(RUNTIME), await compile(PROGRAM));
	} catch (error) {
		return end_badly(error);
	}
}
async function start(runtime, program) {
	r = new WebAssembly.Instance(runtime, { j: host }).exports;
	memory = r.memory;
	const args = node ? node.argv.slice(1) : (globalThis.__nomen_args ?? ["main"]);
	const made = args.map((text) => coder.encode(`${text}\0`));
	const ends = HEAP + made.reduce((sum, text) => sum + text.length, 0);
	const list = (ends + 7) & ~7;
	const heap = (list + made.length * 8 + 23) & ~15;
	if (heap > memory.buffer.byteLength)
		memory.grow(Math.ceil((heap - memory.buffer.byteLength) / 65536));
	let at = HEAP;
	made.forEach((text, i) => {
		bytes(at, text.length).set(text);
		view().setBigUint64(list + i * 8, BigInt(at), true);
		at += text.length;
	});
	r.begin_at(heap, memory.buffer.byteLength);
	const table = r.__indirect_function_table;
	if (table.length < TABLE) table.grow(TABLE - table.length);
	const { main } = new WebAssembly.Instance(program, {
		j: host,
		r: { ...r, table, stack: r.__stack_pointer },
	}).exports;
	// (An error in a task ends the program too.)
	const failed = new Promise((_, no) => {
		stop_all = no;
	});
	const code = can_wait
		? await Promise.race([WebAssembly.promising(main)(args.length, list), failed])
		: main(args.length, list);
	r.fflush(0n);
	if (node) node.exit(code & 255);
	for (const fd of [1, 2]) if (shown[fd]) write_bytes(fd, coder.encode("\n"));
	return code & 255;
}
/** In a page: how the program ended, once it has. */
export const ended = begin();
