#!/bin/bash
# allocs.sh build | run <arguments>: who makes the arrays and maps, and who makes those never freed. `build` compiles a
# copy of the last build's parts (`FROM`: another build's) that counts them by function (in $W/allocs), with the
# checker's values and statuses; `run` runs it and lists the largest.
. "$(dirname "$0")/env.sh"
A=$W/allocs; ulimit -s 65520
if [ "$1" = build ]; then
	[ -n "$AGAIN" ] || rm -rf "$A"; mkdir -p "$A"; cp "${FROM:=$W/pall/split}/main.h" "$A/"
	cat > "$A/count.c" <<'C'
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
static const char *kinds[] = {"ints", "strs", "dicts", "values", "statuses"}, *who = "?";
static const char **owner[5]; static long room[5];
static struct { const char *name; int kind; long made, left; } seen[1 << 16];
static int find(int kind, const char *name) {
	unsigned long i = ((unsigned long)name * 31 + kind * 7919UL) % (1 << 16);
	while (seen[i].name && (seen[i].name != name || seen[i].kind != kind)) i = (i + 1) % (1 << 16);
	seen[i].name = name; seen[i].kind = kind; return i;
}
static void show(void) {
	for (int k = 0; k < 5; k++) for (long i = 0; i < room[k]; i++) if (owner[k][i]) seen[find(k, owner[k][i])].left++;
	for (int i = 0; i < 1 << 16; i++) if (seen[i].name) fprintf(stderr, "@@ %ld %ld %s %s\n", seen[i].left, seen[i].made, kinds[seen[i].kind], seen[i].name);
}
void nomen_who(const char *name) { who = name; }
long long nomen_made(int k, long long id) {
	static int is_set; if (!is_set) { is_set = 1; atexit(show); }
	if (id >= room[k]) {
		long more = id * 2 + 1024; owner[k] = realloc(owner[k], more * sizeof(char *));
		memset(owner[k] + room[k], 0, (more - room[k]) * sizeof(char *)); room[k] = more;
	}
	owner[k][id] = who; seen[find(k, who)].made++; return id;
}
void nomen_gone(int k, long long id) { if (id && id < room[k]) owner[k][id] = 0; }
C
	cat > "$A/count.py" <<'P'
import re, sys
HELPERS = r"child_nodes|node_keys|node_children|object_keys|object_values|object_entries|dict_keys|dict_ids|dict_strs|dict_values|text_split|text_chars|Mixed_\w+|Regexes_\w+|(?:Ints|Strs|Dicts|Arrays)_\w+|\w+_keys|nomen_\w+|add_child\w*|(?:make|copy)_(?:stack_value|status)\w*"
source, to = sys.argv[1:]
text = open(source).read().replace("NOMEN_LOCAL ", "")
text = "void nomen_who(const char *); long long nomen_made(int, long long); void nomen_gone(int, long long);\n" + text
KIND = {"Ints": 0, "Strs": 1, "Dicts": 2}
out, inside = [], ""
head = re.compile(r"^(?!return|else|if|while|for|typedef|struct \w+ \{)[a-z][\w \*\(\)]*?\b(\w+)\([^;]*\)$")
call = re.compile(r"(?<![\w.>])((?:(?:make|copy)_(?:stack_value|status)\w*|child_nodes|node_keys|object_keys|object_values|dict_keys|dict_ids|dict_strs|dict_values|text_split|text_chars|Mixed_items|Regexes_(?:groups|match_all|split)|(?:Ints|Strs|Dicts)_(?:new|duplicate|slice|concat|splice|from_list|from_places|from_dict|of_length))\()")
for k, (rec, pool) in enumerate([("StackValue", "stack_value_pool"), ("Status", "status_pool")], 3):
    text = re.sub(rf"\bPool_{rec}_add\(&{pool}, ([^()]*)\)", rf"nomen_made({k}, Pool_{rec}_add(&{pool}, \1))", text)
    text = re.sub(rf"^(\s*)(Pool_{rec}_release\(&{pool}, ([^()]*)\));", rf"\1nomen_gone({k}, \3); \2;", text, flags=re.M)
lines = text.split("\n")
for i, line in enumerate(lines):
    m = head.match(line.removeprefix("extern inline __attribute__((gnu_inline)) "))
    if m and i + 1 < len(lines) and lines[i + 1].startswith("{"):
        inside = m[1]
        w = re.match(r"(Ints|Strs|Dicts)_(new|release)$", inside)
        if w:
            sig = line
            real = line.replace(inside + "(", inside + "_real(")
            k = KIND[w[1]]
            out.append(sig.replace("extern inline __attribute__((gnu_inline)) ", "") + ";")
            body = f"{{ return nomen_made({k}, {inside}_real(self)); }}" if w[2] == "new" else f"{{ nomen_gone({k}, _nomen_id); {inside}_real(self, _nomen_id); }}"
            if not line.startswith("extern"):
                wrappers = real.replace("(struct", "(struct", 1) + ";\n" + sig + "\n" + body
                out.append(wrappers)
            out.append("static " + real.replace("extern inline __attribute__((gnu_inline)) ", "") if line.startswith("extern") else real)
            continue
    elif inside and not re.fullmatch(HELPERS, inside) and not line.startswith(("extern", "#")) and not m:
        line = call.sub(r"(nomen_who(__func__),0)?0:\1", line)
    out.append(line)
open(to, "w").write("\n".join(out))
P
	for f in "$FROM"/part*.m; do echo "$f"; done | xargs -P 4 -I{} bash -c 'python3 "$0/count.py" "$1" "$0/$(basename "$1")"' "$A" {}
	cd "$A" || exit 1
	# (Only those without an object: after fixing one, compile it alone.)
	for f in part*.m; do [ -f "${f%.m}.o" ] || echo "$f"; done | bash "$DEV/cap.sh" 5000 xargs -P 4 -I{} clang -O1 -w -DNOMEN_LOCAL= -Wno-int-conversion -fno-strict-aliasing -c {} 2>&1 | grep error | head
	clang -Wl,-stack_size,0x20000000 -o compiler count.c part*.o -framework Foundation -framework AppKit 2>&1 | head; ls -la compiler
else
	shift; PATH=$W/pall/stub:$PATH bash "$DEV/cap.sh" "${MAX:-4000}" "$A/compiler" "$@" > "$A/out.txt" 2>&1
	grep -a "^@@ " "$A/out.txt" | sort -k2,2nr > "$A/counts.txt"
	echo "   left    made"; awk '{l[$4] += $2; t[$4] += $3} END {for (k in t) printf "%8d %8d %s\n", l[k], t[k], k}' "$A/counts.txt" | sort -rn
	echo; head -"${N:-40}" "$A/counts.txt" | awk '{printf "%8d %8d %-6s %s\n", $2, $3, $4, $5}'
fi
