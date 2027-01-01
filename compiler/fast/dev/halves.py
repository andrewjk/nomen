#!/usr/bin/env python3
"""halves.py [--seconds N] [--seed N]: check programs as they are while someone types: cut off, or with something taken out or put in twice.
Each has to give errors (or none), and not stop in the middle or go on for ever. Shows each way to go wrong once, with the program in build/halves/."""
import concurrent.futures, glob, os, random, re, subprocess, sys, time

HERE = os.path.dirname(os.path.abspath(__file__))
BUILD = f"{HERE}/../build"
ROOT = f"{HERE}/../../.."


def option(name, other):
    return int(sys.argv[sys.argv.index(name) + 1]) if name in sys.argv else other


def broken(source, r):
    parts = re.findall(r"\s+|\w+|\"(?:\\.|[^\"\\\n])*\"|.", source, re.S)
    for _ in range(r.choice([1, 1, 1, 2, 4])):
        at = r.randrange(len(parts) + 1)
        how = r.randrange(5)
        if how == 0:
            parts = parts[:at]
        elif how == 1:
            del parts[at:at + r.choice([1, 1, 2, 5, 30])]
        elif how == 2:
            parts[at:at] = parts[at:at + r.choice([1, 2, 10])]
        elif how == 3:
            parts.insert(at, r.choice(["(", ")", "{", "}", "[", "]", ".", ",", ":", "=", "<", ">", "\"", "#", "@", "!", "?", "->", "=>", " match ", " if ", " func ", " struct ", " mv ", " out ", " ref ", "\\{"]))
        elif parts:
            other = r.randrange(len(parts))
            at = min(at, len(parts) - 1)
            parts[at], parts[other] = parts[other], parts[at]
        if not parts:
            parts = [" "]
    return "".join(parts)


def run(seed, sources):
    r = random.Random(seed)
    path, source = sources[seed % len(sources)]
    folder = f"{BUILD}/halves/{seed}"
    os.makedirs(folder, exist_ok=True)
    with open(f"{folder}/main.nm", "w") as out:
        out.write(broken(source, r))
    try:
        it = subprocess.run([f"{BUILD}/nomenf", "check", "--in", f"{folder}/main.nm"], capture_output=True, text=True, timeout=10, errors="replace", env={**os.environ, "NOMEN_COLOR": "0"})
        said = it.stdout + it.stderr
        wrong = None
        if it.returncode not in (0, 1):
            wrong = f"ended with {it.returncode}"
        elif re.search(r"^  at compiler/", said, re.M):
            wrong = said.strip().split("\n")[0] + " " + said.strip().split("\n")[-1]
        elif it.returncode == 1 and "rror" not in said:
            wrong = f"said nothing: {said[:80]!r}"
    except subprocess.TimeoutExpired:
        wrong = "goes on for ever"
    if wrong is None:
        os.remove(f"{folder}/main.nm")
        os.rmdir(folder)
    return seed, path, wrong


def main():
    seconds, seed = option("--seconds", 50), option("--seed", random.randrange(1 << 30))
    print(f"seed {seed}")
    sources = [(p, open(p).read()) for p in sorted(glob.glob(f"{ROOT}/bench/nomen/*.nm") + glob.glob(f"{ROOT}/demos/*/src/*.nm") + glob.glob(f"{BUILD}/cases/*.nm"))]
    sources = [(p, s) for p, s in sources if "Controls" not in s]
    ways, count, end = {}, 0, time.time() + seconds
    with concurrent.futures.ThreadPoolExecutor(6) as pool:
        while time.time() < end:
            for which, path, wrong in pool.map(lambda s: run(s, sources), range(seed + count, seed + count + 240)):
                if wrong:
                    ways.setdefault(wrong, []).append(which)
            count += 240
    for wrong, seeds in sorted(ways.items(), key=lambda it: -len(it[1])):
        print(f"{len(seeds)}: {wrong} (build/halves/{seeds[0]}/main.nm)")
    print(f"{count} programs, {sum(map(len, ways.values()))} went wrong")
    sys.exit(1 if ways else 0)


main()
