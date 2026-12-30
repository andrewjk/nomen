// The output is one string in the status, which may be the whole program's. The original sets it
// aside by assigning it, which costs nothing in JavaScript but copies it here. Where the field is given
// a new value before anything can read it, the text is moved out instead; and moved back when what
// holds it isn't used again.

const FIELD = String.raw`status_pool\.(?:at|edit)\((\w+)\)\.(code|headers)`;
const TAKE = new RegExp(String.raw`^(\t+)const (\w+) = ${FIELD}\.copy\(\)$`);
const PASS = new RegExp(String.raw`^(\t+)${FIELD} = ${FIELD}\.copy\(\)$`);
const GIVE = new RegExp(String.raw`^(\t+)${FIELD} = (\w+)\.copy\(\)$`);
const JOIN = new RegExp(String.raw`^(\t+)${FIELD} = (\w+) \+ ${FIELD}$`);
/** `x = (x ?? "") + more` */
const GROW = new RegExp(
	String.raw`^(\t+)status_pool\.edit\((\w+)\)\.(\w+) = \(if status_pool\.at\(\2\)\.\3 != NO_STR -> status_pool\.at\(\2\)\.\3\.copy\(\) else -> ""\) \+ (.*)$`,
);
// Calls that can't read the text. (`build_struct_body` adds to the code, and only that.)
const QUIET = /^(at|edit|copy|tri|new|text|regex|replace|build_struct_body)$/;

const field = (status, name) =>
	new RegExp(String.raw`status_pool\.(at|edit)\(${status}\)\.${name}\b`);

/** Whether the next thing done with the field, from line `i` on, is to give it another value. */
function is_replaced(lines, i, tabs, status, name) {
	const set = `${tabs}status_pool.edit(${status}).${name} = `;
	for (; i < lines.length; i++) {
		const line = lines[i];
		if (/^\s*\/\//.test(line)) continue;
		if (line.startsWith(set)) return !field(status, name).test(line.slice(set.length));
		if (!line.startsWith(tabs) || /\b(return|break|continue)\b/.test(line)) return false;
		if (field(status, name).test(line)) return false;
		if (name === "code" && line.includes("build_struct_body(")) return false;
		if (![...line.matchAll(/(\w+)\(/g)].every((m) => QUIET.test(m[1]))) return false;
	}
	return false;
}

/**
 * Whether all that is done with `name` after line `i` of its function is to put it back. (That no
 * path does so twice is for the compiler to say: it is an error to use what was moved.)
 */
function is_only_given(lines, i, name) {
	const word = new RegExp(String.raw`\b${name}\b`);
	for (i++; i < lines.length && lines[i] !== "}"; i++)
		if (
			word.test(lines[i]) &&
			GIVE.exec(lines[i])?.[4] !== name &&
			JOIN.exec(lines[i])?.[4] !== name
		)
			return false;
	return true;
}

/** `kept` counts what is still copied, to be looked at. */
export function move_output_text(text, kept) {
	const lines = text.split("\n");
	const taken = new Set(); // what holds text that was moved out
	const out = [];
	lines.forEach((line, i) => {
		if (line === "}") taken.clear();
		const take = TAKE.exec(line) ?? undefined;
		if (take) {
			const [, tabs, held, status, name] = take;
			if (is_replaced(lines, i + 1, tabs, status, name)) {
				if (is_only_given(lines, i, held)) taken.add(held);
				out.push(`${tabs}const ${held} = mv status_pool.edit(${status}).${name} swap ""`);
				return;
			}
		}
		const pass = PASS.exec(line);
		if (pass && pass[2] === pass[4] && is_replaced(lines, i + 1, pass[1], pass[4], pass[5])) {
			const [, tabs, status, to, , from] = pass;
			out.push(
				`${tabs}const passed_${i} = mv status_pool.edit(${status}).${from} swap ""`,
				`${tabs}status_pool.edit(${status}).${to} = mv passed_${i}`,
			);
			return;
		}
		const give = GIVE.exec(line);
		if (give && taken.has(give[4])) {
			out.push(line.replace(/ = (\w+)\.copy\(\)$/, " = mv $1"));
			return;
		}
		const join = JOIN.exec(line);
		if (join && join[2] === join[5] && join[3] === join[6] && taken.has(join[4])) {
			const [, tabs, status, name, held] = join;
			out.push(
				`${tabs}const added_${i} = mv status_pool.edit(${status}).${name} swap ""`,
				`${tabs}status_pool.edit(${status}).${name} = mv ${held}`,
				`${tabs}status_pool.edit(${status}).${name} += added_${i}`,
			);
			return;
		}
		const grow = GROW.exec(line);
		if (grow && !field(grow[2], grow[3]).test(grow[4])) {
			const [, tabs, status, name, more] = grow;
			// Text that is held somewhere is added from there. Any other is made first, since making
			// it may read or set the field.
			const held = /^\w+(\(\w+\)\.\w+|\.\w+)*$/.test(more);
			if (!held) out.push(`${tabs}const more_${i} = ${more}`);
			out.push(
				`${tabs}if status_pool.at(${status}).${name} == NO_STR {`,
				`${tabs}\tstatus_pool.edit(${status}).${name} = ""`,
				`${tabs}}`,
				`${tabs}status_pool.edit(${status}).${name} += ${held ? more : `more_${i}`}`,
			);
			return;
		}
		if (take || pass) kept.push(line.trim());
		out.push(line);
	});
	return out.join("\n");
}

/**
 * `X += "a \\{f(b)}"` or `X += f(b)` copies all of X before it calls `f`, which might change it. Making the new
 * text first adds it in place. (What the original adds with `+=` never reads or sets X.)
 */
export function append_in_place(text) {
	return text
		.split("\n")
		.map((line, i) => {
			const m =
				/^(\t+)(\S.*?) \+= (".*\\\{(?:[^{}]|\{[^{}]*\})*?\w\(.*)$/.exec(line) ??
				/^(\t+)(\w+_pool\.edit\(\w+\)\.\w+) \+= ((?:strs\.(?:join|text)|text_\w+)\(.*)$/.exec(line);
			if (!m || /^(const|var|if|while|for|\/\/)\b/.test(m[2]) || m[2].includes('"')) return line;
			return `${m[1]}const text_${i} = ${m[3]}\n${m[1]}${m[2]} += text_${i}`;
		})
		.join("\n");
}

/** Likewise for text that is looked up by its place, once names are places. */
export function append_named_in_place(text) {
	return text.replace(
		/^(\t+)(\w+_pool\.edit\(\w+\)\.\w+) \+= (strs\.text\(.*)$/gm,
		(_, tabs, to, more, at) =>
			`${tabs}const named_${at} = ${more}.copy()\n${tabs}${to} += named_${at}`,
	);
}
