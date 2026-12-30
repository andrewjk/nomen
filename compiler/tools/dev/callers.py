"""callers.py <sample output> <function> [levels]: who the time spent in a function belongs to, from macOS `sample`."""
import collections, re, sys

text = open(sys.argv[1]).read()
text = text[text.index("Call graph"):text.index("Total number")]
want, levels = sys.argv[2], int(sys.argv[3]) if len(sys.argv) > 3 else 2
stack, found, total = [], collections.Counter(), 0
for line in text.split("\n"):
    m = re.match(r"^([ +!:|]*)(\d+) (\S+)", line)
    if not m:
        continue
    depth, count, name = len(m[1]), int(m[2]), m[3]
    while stack and stack[-1][0] >= depth:
        stack.pop()
    total = total or count
    if name == want and not any(n == want for _, n in stack):
        up = [n for _, n in reversed(stack) if n != "<deduplicated_symbol>"]
        found[" < ".join(up[:levels])] += count
    stack.append((depth, name))
for name, count in found.most_common(16):
    print(f"{100 * count / total:5.1f}%  {name}")
