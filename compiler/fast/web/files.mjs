// Files in memory, for a program in a page: what `node:fs` has, as far as the compiler needs it.

const fail = (code, path) => {
	throw Object.assign(new Error(`${code}: ${path}`), { code });
};

/** `start` has the text of each file by its path. What gets written is in `files` too, as bytes. */
export function make_files(start) {
	const coder = new TextEncoder();
	const files = new Map(Object.entries(start));
	const open = new Map();
	let next = 10;
	const clean = (path) => `${path}`.replace(/^\.\//, "").replace(/\/+$/, "") || ".";
	const is_folder = (path) =>
		path === "." || path === "/" || [...files.keys()].some((name) => name.startsWith(`${path}/`));
	const bytes_of = (path) => {
		const had = files.get(path);
		if (typeof had !== "string") return had;
		const made = coder.encode(had);
		files.set(path, made);
		return made;
	};
	const about = (path, how) => {
		const has = files.has(path);
		if (!has && !is_folder(path)) fail("ENOENT", path);
		const number = how?.bigint ? BigInt : Number;
		const known = {
			...{ size: has ? bytes_of(path).length : 0, mode: has ? 0o100755 : 0o40755 },
			...{ dev: 1, nlink: 1, ino: 1, uid: 0, gid: 0, blocks: 0, blksize: 4096 },
			...{ atimeNs: 0, mtimeNs: 0, ctimeNs: 0, birthtimeNs: 0 },
		};
		for (const name in known) known[name] = number(known[name]);
		return {
			...known,
			isFile: () => has,
			isDirectory: () => !has,
			isSymbolicLink: () => false,
		};
	};
	return {
		files,
		constants: { O_CREAT: 0x200, O_TRUNC: 0x400, O_APPEND: 8, O_EXCL: 0x800, X_OK: 1 },
		openSync(path, flags) {
			const name = clean(path);
			if (!files.has(name)) {
				if (!(flags & 0x200)) fail("ENOENT", name);
				files.set(name, new Uint8Array());
			}
			if (flags & 0x400) files.set(name, new Uint8Array());
			open.set(next, { name, at: 0 });
			return next++;
		},
		closeSync(fd) {
			open.delete(fd);
		},
		readSync(fd, to, _, count, at) {
			const file = open.get(fd) ?? fail("EBADF", fd);
			const from = at ?? file.at;
			const part = bytes_of(file.name).subarray(from, from + count);
			to.set(part);
			file.at = from + part.length;
			return part.length;
		},
		writeSync(fd, from, start = 0) {
			const file = open.get(fd) ?? fail("EBADF", fd);
			const had = bytes_of(file.name);
			const part = from.subarray(start);
			const made = new Uint8Array(had.length + part.length);
			made.set(had);
			made.set(part, had.length);
			files.set(file.name, made);
			return part.length;
		},
		fstatSync: (fd, how) => about((open.get(fd) ?? fail("EBADF", fd)).name, how),
		statSync: (path, how) => about(clean(path), how),
		lstatSync: (path, how) => about(clean(path), how),
		accessSync: (path) => void about(clean(path)),
		realpathSync: (path) => clean(path),
		chmodSync() {},
		mkdirSync() {},
		unlinkSync(path) {
			if (!files.delete(clean(path))) fail("ENOENT", path);
		},
		readdirSync(path) {
			const folder = clean(path);
			const before = folder === "." ? "" : `${folder}/`;
			const names = new Set();
			for (const name of files.keys())
				if (name.startsWith(before)) names.add(name.slice(before.length).split("/")[0]);
			if (!names.size) fail("ENOENT", path);
			return [...names];
		},
	};
}
