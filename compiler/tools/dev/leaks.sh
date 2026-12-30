#!/bin/bash
# leaks.sh <port args…>: run the port, and list what made the lists, texts and maps that were
# never freed. Recompiles only the part of the last build (build.sh) that has them. DEPTH: how many callers to show.
. "$(dirname "$0")/env.sh"
S=$W/pall/split; L=$W/leaks; cd "$OLDPWD" || exit 1
if [ ! -x "$L/port" ] || [ "$W/pall/compiler_o2" -nt "$L/port" ]; then
	rm -rf "$L"; mkdir -p "$L"
	cat > "$L/leaks.c" <<'C'
#include <dlfcn.h>
#include <execinfo.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#define DEEP 12
#define SITES (1 << 22)
static struct site { unsigned long hash; void *at[DEEP]; int n; long made, left; } *sites;
static int *of[3]; static long room[3];
static void report(void);
void leak_made(int kind, long long id) {
	if (!sites) { sites = calloc(SITES, sizeof *sites); atexit(report); }
	void *at[DEEP + 2]; int n = backtrace(at, DEEP + 2) - 2;
	unsigned long h = kind + 1; for (int i = 0; i < n; i++) h = (h ^ (unsigned long)at[i + 2]) * 0x9E3779B97F4A7C15ul, h ^= h >> 29;
	unsigned long s = h % SITES; while (sites[s].n && sites[s].hash != h) s = (s + 1) % SITES;
	if (!sites[s].n) { sites[s].hash = h; sites[s].n = n; memcpy(sites[s].at, at + 2, n * sizeof(void *)); }
	while (id >= room[kind]) { long to = room[kind] ? room[kind] * 2 : 1 << 20; of[kind] = realloc(of[kind], to * 4); memset(of[kind] + room[kind], 0, (to - room[kind]) * 4); room[kind] = to; }
	sites[s].made++; sites[s].left++; of[kind][id] = s + 1;
}
void leak_freed(int kind, long long id) { if (id > 0 && id < room[kind] && of[kind][id]) { sites[of[kind][id] - 1].left--; of[kind][id] = 0; } }
static void report(void) {
	FILE *f = fopen(getenv("LEAKS"), "w");
	for (long s = 0; s < SITES; s++) if (sites[s].left > 0) {
		fprintf(f, "%ld %ld", sites[s].left, sites[s].made);
		for (int i = 0; i < sites[s].n; i++) { Dl_info d; fprintf(f, " %s", dladdr(sites[s].at[i], &d) && d.dli_sname ? d.dli_sname : "?"); }
		fprintf(f, "\n");
	}
	fclose(f);
}
C
	clang -O2 -w -c -o "$L/leaks.o" "$L/leaks.c" || exit 1
	cp "$S"/part*.o "$L/"
	for p in "$S"/part*.m; do
		grep -qE '^long long (Ints|Strs|Dicts)_new\(struct' "$p" || continue
		b=$(basename "$p" .m)
		awk '
			BEGIN { k["Ints"] = 0; k["Strs"] = 1; k["Dicts"] = 2 }
			match($0, /^long long (Ints|Strs|Dicts)_new\(struct [A-Za-z]+ \*self\)$/) {
				t = $3; sub(/_new.*/, "", t)
				print "void leak_made(int, long long); void leak_freed(int, long long); long long " t "_made(struct " t " *self);"
				print "__attribute__((noinline)) long long " t "_new(struct " t " *self) { long long id = " t "_made(self); leak_made(" k[t] ", id); return id; }"
				sub(t "_new", t "_made")
			}
			{ print }
			/^void (Ints|Strs|Dicts)_release\(struct [A-Za-z]+ \*self, long long _nomen_id\)$/ { t = $2; sub(/_release.*/, "", t); inside = t }
			inside && /^\{/ { print "leak_freed(" k[inside] ", _nomen_id);"; inside = "" }
		' "$p" > "$S/leak_$b.m"
		(cd "$S" && clang -O2 -w -Wno-int-conversion -fno-strict-aliasing -c -o "$L/$b.o" "leak_$b.m") || exit 1
		rm "$S/leak_$b.m"
	done
	clang -Wl,-stack_size,0x20000000 -o "$L/port" "$L"/part*.o "$L/leaks.o" -framework Foundation -framework AppKit || exit 1
fi
# (The stand-in for clang: only the port is of interest.)
PATH=$W/pall/stub:$PATH LEAKS=$L/out.txt bash "$DEV/cap.sh" "${CAP:-5000}" "$L/port" "$@" > "$L/log" 2>&1; tail -1 "$L/log"
python3 - "$L/out.txt" "${DEPTH:-2}" <<'P'
import collections, re, sys
left, made = collections.Counter(), collections.Counter()
for l in open(sys.argv[1]):
    a, b, *at = l.split(); own = [f for f in at if not re.match(r"(Ints|Strs|Dicts|Mixed|Lent\w+|Arrays)_|\?", f)]
    k = " < ".join(own[:int(sys.argv[2])]); left[k] += int(a); made[k] += int(b)
print(sum(left.values()), "left of", sum(made.values()))
for k, n in left.most_common(60): print(f"{n:9} of {made[k]:9} {k}")
P
