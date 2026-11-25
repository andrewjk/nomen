import path from "node:path";
import { pathToFileURL } from "node:url";

import type { DebugLineMap } from "../build_common/debug_info.ts";

/**
 * JS-backend source maps (docs/DEBUGGING.md). Statement emission prefixes
 * the statement's first line with an inline marker carrying the node's
 * joined-source offset; the finalizer strips the markers and records each
 * one's generated line/column as a v3 source-map segment pointing at the
 * `.nm` file and line the offset maps to.
 */

const MARKER_OPEN = "/*@nm:";
const MARKER_RE = /\/\*@nm:(\d+)\*\//g;

export function source_map_marker(offset: number): string {
	return `${MARKER_OPEN}${offset}*/`;
}

const BASE64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function vlq(value: number): string {
	let v = value < 0 ? (-value << 1) | 1 : value << 1;
	let out = "";
	do {
		let digit = v & 31;
		v >>>= 5;
		if (v > 0) digit |= 32;
		out += BASE64[digit];
	} while (v > 0);
	return out;
}

export function finalize_source_map(
	code: string,
	map: DebugLineMap,
	file?: string,
): { code: string; map: string } {
	const sources: string[] = [];
	const source_index = new Map<string, number>();
	const lines = code.split("\n");
	const mappings: string[] = [];
	// Fields are delta-encoded across the whole map (column resets per line).
	let prev_source = 0;
	let prev_line = 0;
	let prev_column = 0;
	for (let l = 0; l < lines.length; l++) {
		const line = lines[l];
		if (line.indexOf(MARKER_OPEN) === -1) {
			mappings.push("");
			continue;
		}
		let stripped = "";
		let last = 0;
		let prev_gen_column = 0;
		const segments: string[] = [];
		for (const m of line.matchAll(MARKER_RE)) {
			stripped += line.slice(last, m.index);
			last = m.index! + m[0].length;
			const pos = map.lookup(Number(m[1]));
			if (!pos) continue;
			let index = source_index.get(pos.file);
			if (index === undefined) {
				index = sources.length;
				sources.push(pos.file);
				source_index.set(pos.file, index);
			}
			const gen_column = stripped.length;
			segments.push(
				vlq(gen_column - prev_gen_column) +
					vlq(index - prev_source) +
					vlq(pos.line - 1 - prev_line) +
					vlq(pos.column - 1 - prev_column),
			);
			prev_gen_column = gen_column;
			prev_source = index;
			prev_line = pos.line - 1;
			prev_column = pos.column - 1;
		}
		stripped += line.slice(last);
		lines[l] = stripped;
		mappings.push(segments.join(","));
	}
	const source_map = {
		version: 3,
		file: file ? path.basename(file) : undefined,
		sources: sources.map((s) => (path.isAbsolute(s) ? pathToFileURL(s).href : s)),
		names: [],
		mappings: mappings.join(";"),
	};
	return { code: lines.join("\n"), map: JSON.stringify(source_map) };
}
